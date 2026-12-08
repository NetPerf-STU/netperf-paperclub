import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  browserPassword,
  resetBrowserDatabase,
} from "./fixtures/browser-db.ts";
import type {
  Presentation,
  ResearchThreadDetail,
} from "../src/shared/types.ts";

test.beforeEach(resetBrowserDatabase);
test.use({ actionTimeout: 10000 });

const headers = { Origin: "http://127.0.0.1:4173" };
const original = Buffer.from("%PDF-1.7\n% first weekly presentation\n%%EOF\n");
const revised = Buffer.from(
  "%PDF-1.7\n% corrected experiments and conclusions\n%%EOF\n",
);

async function login(page: Page, username = "alice") {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(browserPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "All Paper", exact: true }),
  ).toBeVisible();
}

async function createTalk(
  page: Page,
  title: string,
  threadId?: string,
): Promise<Presentation> {
  const response = await page.request.post("/api/presentations", {
    headers,
    data: {
      title,
      date: "2026-11-18",
      presenter: "Alice",
      kind: "technical",
      threadId,
    },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

async function createTopic(
  page: Page,
  title: string,
): Promise<ResearchThreadDetail> {
  const response = await page.request.post("/api/research-threads", {
    headers,
    data: { title },
  });
  expect(response.status()).toBe(201);
  return response.json();
}

async function talk(page: Page, id: string): Promise<Presentation> {
  const response = await page.request.get(`/api/presentations/${id}`);
  expect(response.status()).toBe(200);
  return response.json();
}

async function expectBytes(page: Page, url: string, bytes: Buffer) {
  const response = await page.request.get(url);
  expect(response.status()).toBe(200);
  expect(await response.body()).toEqual(bytes);
}

test("correct a misplaced slide, replace it with history, and recover deleted files", async ({
  page,
}) => {
  test.setTimeout(90000);
  await login(page);
  const source = await createTalk(page, "Wrong weekly session");
  const target = await createTalk(page, "Correct weekly session");
  await page.goto(`/#presentation/${source.id}`);
  await page.getByLabel("Add slides", { exact: true }).setInputFiles({
    name: "draft.pdf",
    mimeType: "application/pdf",
    buffer: original,
  });
  await page
    .getByRole("button", { name: "Upload slides", exact: true })
    .click();
  await expect(
    page.getByRole("link", { name: "draft.pdf", exact: true }),
  ).toBeVisible();
  const uploaded = await talk(page, source.id);
  const slideId = uploaded.slides[0].id;
  const oldLocation = uploaded.slides[0].url;

  await page.getByRole("button", { name: "Rename", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("File name", { exact: true })
    .fill("weekly-slides.pdf");
  const concurrentEdit = await page.request.patch(
    `/api/presentations/${source.id}`,
    {
      headers,
      data: {
        revision: uploaded.revision,
        summary: "Updated in another browser tab",
      },
    },
  );
  expect(concurrentEdit.status()).toBe(200);
  await dialog.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(dialog.getByRole("alert")).toContainText("changed");
  await expect(dialog.getByLabel("File name", { exact: true })).toHaveValue(
    "weekly-slides.pdf",
  );
  expect((await talk(page, source.id)).slides[0].name).toBe("draft.pdf");
  await dialog
    .getByRole("button", { name: "Refresh and close", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("button", { name: "Rename", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("File name", { exact: true })
    .fill("weekly-slides.pdf");
  await dialog.getByRole("button", { name: "Save name", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  await expect(
    page.getByRole("link", { name: "weekly-slides.pdf", exact: true }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Replace", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Replacement slides", { exact: true }).setInputFiles({
    name: "weekly-slides.pdf",
    mimeType: "application/pdf",
    buffer: revised,
  });
  await dialog
    .getByRole("button", { name: "Replace file", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  let current = await talk(page, source.id);
  expect(current.slides[0].id).toBe(slideId);
  expect(current.slides[0].version).toBe(2);
  await expectBytes(page, current.slides[0].url, revised);
  await expectBytes(
    page,
    current.slides[0].versions.find((v) => v.version === 1)!.url,
    original,
  );

  await page
    .getByRole("button", { name: "Version history", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await expect(dialog.getByText("Version 1", { exact: true })).toBeVisible();
  await dialog
    .getByRole("button", { name: "Restore version 1", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  current = await talk(page, source.id);
  expect(current.slides[0].version).toBe(3);
  await expectBytes(page, current.slides[0].url, original);

  await page.getByRole("button", { name: "Move", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Search presentations", { exact: true })
    .fill("Correct weekly session");
  await dialog.getByRole("radio", { name: /Correct weekly session/ }).check();
  await dialog.getByRole("button", { name: "Move file", exact: true }).click();
  await expect(dialog).toHaveCount(0);
  expect((await talk(page, source.id)).slides).toHaveLength(0);
  expect((await page.request.get(oldLocation)).status()).toBe(404);
  const moved = await talk(page, target.id);
  expect(moved.slides[0].id).toBe(slideId);
  expect(moved.slides[0].versions).toHaveLength(3);
  await expectBytes(page, moved.slides[0].url, original);

  await page.goto(`/#presentation/${target.id}`);
  await page.getByRole("button", { name: "Delete file", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Move to trash", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect((await talk(page, target.id)).slides).toHaveLength(0);
  expect((await page.request.get(moved.slides[0].url)).status()).toBe(404);
  expect(
    (await page.request.get(moved.slides[0].versions[0].url)).status(),
  ).toBe(404);
  await page.getByText("Deleted slides (1)", { exact: true }).click();
  await page.getByRole("button", { name: "Restore file", exact: true }).click();
  await expect(
    page.getByRole("link", { name: /\.pdf$/, exact: false }).first(),
  ).toBeVisible();
  expect((await talk(page, target.id)).trashedSlides).toHaveLength(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "Version history", exact: true }),
  ).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze())
      .violations,
  ).toEqual([]);
  await page.screenshot({
    path: "reports/presentation-maintenance-mobile.png",
    fullPage: true,
  });
});

test("edit a presentation without losing legacy fields and recover presentations and topics independently", async ({
  page,
}) => {
  await login(page);
  const originalTopic = await createTopic(page, "Original direction");
  const presentation = await createTalk(
    page,
    "Movable weekly talk",
    originalTopic.id,
  );
  const legacyFields = {
    summary: "Original meeting notes",
    referenceUrl: "https://example.org/reference",
    threadId: originalTopic.id,
  };
  expect(
    (
      await page.request.patch(`/api/presentations/${presentation.id}`, {
        headers,
        data: { revision: presentation.revision, ...legacyFields },
      })
    ).ok(),
  ).toBe(true);
  await page.goto(`/#presentation/${presentation.id}`);
  await page
    .getByRole("button", { name: "Edit presentation", exact: true })
    .click();
  let dialog = page.getByRole("dialog");
  for (const field of [
    "Status",
    "Summary & takeaways",
    "Reference URL",
    "Follow-up topic",
  ])
    await expect(dialog.getByLabel(field, { exact: true })).toHaveCount(0);
  await dialog.getByLabel("Date", { exact: true }).fill("2026-11-25");
  await dialog.getByLabel("Tags", { exact: true }).fill("corrected, RDMA");
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(await talk(page, presentation.id)).toMatchObject(legacyFields);

  await page.goto(`/#research-thread/${originalTopic.id}`);
  await page.getByRole("button", { name: "Delete topic", exact: true }).click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Move to trash", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  const retained = await talk(page, presentation.id);
  expect(retained.threadId).toBe(originalTopic.id);
  expect(retained.threadDeleted).toBe(true);
  await page.getByRole("link", { name: "Trash", exact: true }).click();
  await page.getByRole("button", { name: "Topics", exact: true }).click();
  await page
    .getByRole("button", { name: "Restore topic", exact: true })
    .click();
  await expect
    .poll(async () => (await talk(page, presentation.id)).threadDeleted)
    .toBe(false);

  await page.goto(`/#presentation/${presentation.id}`);
  await page
    .getByRole("button", { name: "Delete presentation", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Move to trash", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  expect(
    (await page.request.get(`/api/presentations/${presentation.id}`)).status(),
  ).toBe(404);
  await page.getByRole("link", { name: "Trash", exact: true }).click();
  await page
    .getByRole("button", { name: "Restore presentation", exact: true })
    .click();
  await expect
    .poll(async () =>
      (
        await page.request.get(`/api/presentations/${presentation.id}`)
      ).status(),
    )
    .toBe(200);
  const restored = await talk(page, presentation.id);
  expect(restored.threadId).toBe(originalTopic.id);
  expect(restored.tags).toEqual(["corrected", "RDMA"]);
  expect(restored.date).toBe("2026-11-25");
  await page.goto(`/#research-thread/${originalTopic.id}`);
  await expect(
    page.getByRole("link", { name: "Movable weekly talk", exact: true }),
  ).toBeVisible();
});

test("members can correct and recover their own progress without editing someone else's", async ({
  page,
  browser,
}) => {
  await login(page);
  const topic = await createTopic(page, "Experiment follow-up");
  const response = await page.request.post(
    `/api/research-threads/${topic.id}/updates`,
    { headers, data: { body: "Owner's protected update" } },
  );
  expect(response.status()).toBe(201);
  const context = await browser.newContext();
  const bob = await context.newPage();
  await login(bob, "bob");
  await bob.goto(`/#research-thread/${topic.id}`);
  await expect(
    bob.getByRole("button", { name: "Edit update", exact: true }),
  ).toHaveCount(0);
  await bob
    .getByLabel("Add an update", { exact: true })
    .fill("Baseline value is 10");
  await bob.getByRole("button", { name: "Post update", exact: true }).click();
  await expect(
    bob.getByText("Baseline value is 10", { exact: true }),
  ).toBeVisible();
  await bob.getByRole("button", { name: "Edit update", exact: true }).click();
  let dialog = bob.getByRole("dialog");
  await dialog
    .getByRole("textbox", { name: "Update text", exact: true })
    .fill("Baseline value is 12; corrected measurement");
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await expect(
    bob.getByText("Baseline value is 12; corrected measurement", {
      exact: true,
    }),
  ).toBeVisible();
  await bob.getByRole("button", { name: "Delete update", exact: true }).click();
  dialog = bob.getByRole("dialog");
  await dialog
    .getByRole("button", { name: "Move to trash", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await bob.getByText("Deleted updates (1)", { exact: true }).click();
  await bob
    .getByRole("button", { name: "Restore update", exact: true })
    .click();
  await expect(
    bob.getByText("Baseline value is 12; corrected measurement", {
      exact: true,
    }),
  ).toBeVisible();
  await page.goto(`/#research-thread/${topic.id}`);
  await expect(
    page.getByRole("button", { name: "Edit update", exact: true }),
  ).toHaveCount(1);
  await expect(
    page.getByText("Baseline value is 12; corrected measurement", {
      exact: true,
    }),
  ).toBeVisible();
  await context.close();
});
