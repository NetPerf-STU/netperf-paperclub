import { test, expect, type Page } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import {
  browserPassword,
  resetBrowserDatabase,
} from "./fixtures/browser-db.ts";

test.beforeEach(resetBrowserDatabase);
test.use({ actionTimeout: 10000 });

async function login(page: Page, username = "alice") {
  await page.goto("/");
  await page.getByLabel("Username", { exact: true }).fill(username);
  await page.getByLabel("Password", { exact: true }).fill(browserPassword);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "All Paper", exact: true }),
  ).toBeVisible();
}

test("weekly sharing: topic, planned talk, slides, presented paper and member follow-up", async ({
  page,
  browser,
}) => {
  test.setTimeout(90000);
  await login(page);
  await page.getByRole("link", { name: "Presentations", exact: true }).click();
  await expect(
    page.getByRole("heading", { name: "No presentations yet", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: "New presentation", exact: true }),
  ).toBeInViewport();
  await expect(
    page.getByRole("searchbox", { name: "Search presentations" }),
  ).toBeHidden();
  await expect(page.getByLabel("From date", { exact: true })).toBeHidden();
  await page.screenshot({
    path: "reports/presentations-archive-empty.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(
    page.getByRole("button", { name: "New presentation", exact: true }),
  ).toBeInViewport();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
  await page.setViewportSize({ width: 1440, height: 1000 });
  await page
    .getByRole("link", { name: "Topic follow-up", exact: true })
    .click();
  await page.getByRole("button", { name: "New topic", exact: true }).click();
  let dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Topic title", { exact: true })
    .fill("Programmable switching follow-up");
  await dialog
    .getByLabel("Description", { exact: true })
    .fill("Keep the reading discussion and implementation work together.");
  await dialog
    .getByLabel("Current progress", { exact: true })
    .fill("Literature review started.");
  await dialog
    .getByLabel("Open questions", { exact: true })
    .fill("Which evaluation setup can we reproduce?");
  await dialog
    .getByRole("button", { name: "Create topic", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "Programmable switching follow-up",
      exact: true,
    }),
  ).toBeVisible();
  const topicUrl = page.url();
  await page
    .getByRole("button", { name: "Add presentation", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog
    .getByLabel("Topic", { exact: true })
    .fill("MirSwitch reading session");
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
  const tomorrow = new Date(Date.parse(today + "T00:00:00Z") + 86400000)
    .toISOString()
    .slice(0, 10);
  await dialog.getByLabel("Date", { exact: true }).fill(tomorrow);
  await dialog.getByLabel("Presenter", { exact: true }).fill("Alice");
  await dialog
    .getByLabel("Tags", { exact: true })
    .fill("switching, reproducibility");
  for (const field of [
    "Status",
    "Summary & takeaways",
    "Reference URL",
    "Follow-up topic",
  ])
    await expect(dialog.getByLabel(field, { exact: true })).toHaveCount(0);
  await dialog.getByLabel("Search papers", { exact: true }).fill("MirSwitch");
  await expect(dialog.locator(".sharing-paper-choice")).toHaveCount(1);
  await dialog.locator(".sharing-paper-choice input").check();
  // Exercise the actual HTTP upload path beyond the old 2 MiB JSON limit.
  const slides = Buffer.concat([
    Buffer.from("%PDF-1.4\n% synthetic slide transport fixture\n"),
    Buffer.alloc(3 * 1024 * 1024, 32),
    Buffer.from("\n%%EOF\n"),
  ]);
  await dialog.getByLabel(/^Upload files/).setInputFiles({
    name: "MirSwitch 讨论.pdf",
    mimeType: "application/pdf",
    buffer: slides,
  });

  await dialog
    .getByRole("button", { name: "Create presentation", exact: true })
    .click();
  await expect(
    page.getByRole("heading", {
      name: "MirSwitch reading session",
      exact: true,
    }),
  ).toBeVisible();
  const talkUrl = page.url();
  const talkId = talkUrl.split("#presentation/")[1];
  const talkResponse = await page.request.get(`/api/presentations/${talkId}`);
  expect(talkResponse.ok()).toBe(true);
  const talk = await talkResponse.json();
  expect(talk.status).toBe("planned");
  expect(talk.slides).toHaveLength(1);
  expect(talk.paperIds).toHaveLength(1);

  const fileLink = page.getByRole("link", {
    name: "MirSwitch 讨论.pdf",
    exact: true,
  });
  await expect(fileLink).toBeVisible();
  const downloadPath = (await fileLink.getAttribute("href"))!;
  const download = await page.request.get(downloadPath);
  expect(download.status()).toBe(200);
  expect(await download.body()).toEqual(slides);
  const unauthenticated = await browser.newContext();
  expect(
    (
      await unauthenticated.request.get(new URL(downloadPath, page.url()).href)
    ).status(),
  ).toBe(401);
  await unauthenticated.close();
  await page.goto("/#presentations");
  await expect(
    page.getByRole("link", { name: /Download slides/ }),
  ).toHaveAttribute("href", downloadPath);

  await page.goto(`/#paper/${talk.paperIds[0]}`);
  await expect(
    page.getByText("No presentations have been recorded for this paper yet."),
  ).toBeVisible();
  await page.goto(talkUrl);
  await page
    .getByRole("button", { name: "Edit presentation", exact: true })
    .click();
  dialog = page.getByRole("dialog");
  await dialog.getByLabel("Date", { exact: true }).fill(today);
  await dialog
    .getByRole("button", { name: "Save changes", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await page.goto(`/#paper/${talk.paperIds[0]}`);
  await expect(
    page
      .getByRole("region", { name: "Past presentations" })
      .getByRole("link", { name: "MirSwitch reading session", exact: true }),
  ).toBeVisible();

  const context = await browser.newContext();
  const bob = await context.newPage();
  await login(bob, "bob");
  await bob.goto(talkUrl);
  await expect(
    bob.getByRole("heading", {
      name: "MirSwitch reading session",
      exact: true,
    }),
  ).toBeVisible();
  await expect(
    bob.getByRole("button", { name: "Edit presentation", exact: true }),
  ).toHaveCount(0);
  await bob.goto(topicUrl);
  await expect(
    bob.getByRole("link", { name: "MirSwitch reading session", exact: true }),
  ).toBeVisible();
  await bob
    .getByLabel("Add an update", { exact: true })
    .fill("Reproduction environment is ready; compare the baseline next week.");
  await bob.getByRole("button", { name: "Post update", exact: true }).click();
  await expect(
    bob.getByText(
      "Reproduction environment is ready; compare the baseline next week.",
      { exact: true },
    ),
  ).toBeVisible();
  await page.goto(topicUrl);
  await expect(
    page.getByText(
      "Reproduction environment is ready; compare the baseline next week.",
      { exact: true },
    ),
  ).toBeVisible();
  await expect(
    page.getByText("Which evaluation setup can we reproduce?", { exact: true }),
  ).toBeVisible();
  expect(
    (await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa"]).analyze())
      .violations,
  ).toEqual([]);
  await page.screenshot({
    path: "reports/presentations-topic-desktop.png",
    fullPage: true,
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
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
    path: "reports/presentations-topic-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
  await context.close();
});

test("presentation archive filters retain shared records after reload", async ({
  page,
}) => {
  await login(page);
  const headers = { Origin: "http://127.0.0.1:4173" };
  for (const [kind, title, presenter, tags] of [
    ["paper", "Congestion control reading", "Alice", ["transport"]],
    ["technical", "Switch telemetry tutorial", "Bob", ["telemetry"]],
  ] as const) {
    const result = await page.request.post("/api/presentations", {
      headers,
      data: {
        title,
        presenter,
        kind,
        tags,
        date: "2026-11-18",
        status: "presented",
      },
    });
    expect(result.status()).toBe(201);
  }
  await page.goto("/#presentations?kind=technical&tag=telemetry");
  await expect(
    page.getByRole("link", { name: "Switch telemetry tutorial", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Congestion control reading", exact: true }),
  ).toHaveCount(0);
  await page.reload();
  await expect(
    page.getByRole("link", { name: "Switch telemetry tutorial", exact: true }),
  ).toBeVisible();
  await page.goto("/#presentations?kind=paper");
  await expect(
    page.getByRole("link", { name: "Congestion control reading", exact: true }),
  ).toBeVisible();
  await expect(
    page.getByRole("link", { name: "Switch telemetry tutorial", exact: true }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Archive", exact: true }).click();
  await expect(
    page.getByRole("link", { name: "Switch telemetry tutorial", exact: true }),
  ).toBeVisible();
  await page.screenshot({
    path: "reports/presentations-archive-list.png",
    animations: "disabled",
  });
  await page.setViewportSize({ width: 390, height: 844 });
  const search = page.getByRole("searchbox", { name: "Search presentations" });
  await expect(page.getByLabel("From date", { exact: true })).toBeHidden();
  await page.getByRole("button", { name: /More filters/i }).click();
  const tag = page.getByRole("combobox", { name: "Tag", exact: true });
  await tag.selectOption("telemetry");
  await expect(
    page.getByRole("link", { name: "Congestion control reading", exact: true }),
  ).toBeHidden();
  await search.fill("no matching talk");
  await expect(
    page.getByRole("heading", { name: "No matching presentations" }),
  ).toBeVisible();
  await expect(search).toBeVisible();
  await page
    .getByRole("button", { name: "Reset filters", exact: true })
    .click();
  await expect(search).toHaveValue("");
  await expect(
    page.getByRole("link", { name: "Congestion control reading", exact: true }),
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
    path: "reports/presentations-archive-mobile.png",
    fullPage: true,
    animations: "disabled",
  });
});

test("members can upload files from the archive and retry just the failed file", async ({
  page,
  browser,
}) => {
  await login(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/#presentations");
  const files = [
    {
      name: "组会 slides.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% Quick upload fixture\n%%EOF\n"),
    },
    {
      name: "第二场.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# 本周讨论\n\n下一步：复现实验。"),
    },
  ];

  const attempts: string[] = [];
  await page.route("**/api/presentations/upload-file", async (route) => {
    const filename = decodeURIComponent(
      route.request().headers()["x-file-name"],
    );
    attempts.push(filename);
    if (
      filename === files[1].name &&
      attempts.filter((name) => name === filename).length === 1
    ) {
      await route.fulfill({
        status: 503,
        json: { error: "Temporary upload failure." },
      });
    } else {
      await route.continue();
    }
  });

  const upload = page.getByRole("button", { name: /Upload files/i });
  await expect(upload).toBeInViewport();
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    upload.click(),
  ]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(files);
  const rows = page.getByRole("article");
  await expect(rows).toHaveCount(1);
  const retry = page.getByRole("button", { name: /Retry/i });
  await expect(retry).toBeVisible();
  await retry.click();
  await expect(rows).toHaveCount(2);
  expect(attempts).toEqual([files[0].name, files[1].name, files[1].name]);
  await page.reload();

  for (const file of files) {
    const link = rows.locator(`a[download="${file.name}"]`);
    await expect(link).toBeVisible();
    const url = await link.getAttribute("href");
    const response = await page.request.get(url!);
    expect(response.status()).toBe(200);
    expect(await response.body()).toEqual(file.buffer);
  }
  const markdown = rows.filter({
    has: page.locator('a[download="第二场.md"]'),
  });
  await markdown.getByRole("button", { name: /Preview/i }).click();
  await expect(page.getByRole("dialog")).toContainText("下一步：复现实验。");
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);

  // A second ordinary member can read the new files without editing the upload.
  const other = await browser.newContext();
  const bob = await other.newPage();
  await login(bob, "bob");
  await bob.goto("/#presentations");
  const shared = bob.locator('a[download="第二场.md"]');
  await expect(shared).toBeVisible();
  const download = await bob.request.get((await shared.getAttribute("href"))!);
  expect(download.status()).toBe(200);
  expect(await download.body()).toEqual(files[1].buffer);
  await other.close();
});

test("new presentation retries outstanding files without re-creating the talk", async ({
  page,
}) => {
  await login(page);
  await page.goto("/#presentations");
  await page
    .getByRole("button", { name: "New presentation", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  const files = [
    {
      name: "Weekly slides.pdf",
      mimeType: "application/pdf",
      buffer: Buffer.from("%PDF-1.4\n% slides\n%%EOF\n"),
    },
    {
      name: "Notes.md",
      mimeType: "text/markdown",
      buffer: Buffer.from("# Notes\n"),
    },
  ];
  await dialog.getByLabel(/^Upload files/).setInputFiles(files);
  await expect(dialog.getByLabel("Topic", { exact: true })).toHaveValue(
    "Weekly slides",
  );
  await expect(dialog.getByLabel("Presenter", { exact: true })).toHaveValue(
    "Alice",
  );
  await dialog.getByLabel("Date", { exact: true }).fill("2001-01-01");
  const posts: string[] = [];
  await page.route("**/api/presentations/*/slides", async (route) => {
    const name = decodeURIComponent(route.request().headers()["x-file-name"]);
    posts.push(name);
    if (name === files[1].name && posts.length === 2) {
      await route.fulfill({
        status: 503,
        json: { error: "Temporary upload failure." },
      });
    } else await route.continue();
  });
  await dialog
    .getByRole("button", { name: "Create presentation", exact: true })
    .click();
  const retry = dialog.getByRole("button", {
    name: "Retry remaining files",
    exact: true,
  });
  await expect(retry).toBeVisible();
  await expect(dialog).toContainText("Notes.md");
  expect(
    (await (await page.request.get("/api/presentations")).json()).total,
  ).toBe(1);
  await retry.click();
  await expect(dialog).toHaveCount(0);
  expect(posts).toEqual([files[0].name, files[1].name, files[1].name]);
  const archive = await (await page.request.get("/api/presentations")).json();
  expect(archive.total).toBe(1);
  const [record] = archive.presentations;
  expect(record).toMatchObject({
    title: "Weekly slides",
    status: "presented",
    presenter: "Alice",
    fileOnly: false,
  });
  expect(record.slides.map((f: { name: string }) => f.name).sort()).toEqual(
    files.map((f) => f.name).sort(),
  );
  await expect(
    page.getByRole("heading", { name: "Weekly slides", exact: true }),
  ).toBeVisible();
  for (const f of files) {
    await expect(
      page.getByRole("link", { name: f.name, exact: true }),
    ).toBeVisible();
  }
});

test("renamed member can sign in and record a talk under their new display name", async ({
  page,
}) => {
  await login(page);
  const account = page.getByRole("link", {
    name: "Account settings",
    exact: true,
  });
  await account.click();
  const form = page.getByRole("region", { name: "Profile", exact: true });
  await form.getByLabel("Username", { exact: true }).fill("alice_lab");
  await form.getByLabel("Display name", { exact: true }).fill("周同学");
  await form.getByRole("button", { name: "Save profile", exact: true }).click();
  await expect(account).toHaveText("周同学");
  await page.getByRole("button", { name: "Sign out", exact: true }).click();
  await login(page, "alice_lab");
  await page.goto("/#presentations");
  await page
    .getByRole("button", { name: "New presentation", exact: true })
    .click();
  const dialog = page.getByRole("dialog");
  await expect(dialog.getByLabel("Presenter", { exact: true })).toHaveValue(
    "周同学",
  );
  await dialog.getByLabel("Topic", { exact: true }).fill("Open networking");
  await dialog
    .getByRole("button", { name: "Create presentation", exact: true })
    .click();
  await expect(dialog).toHaveCount(0);
  await page.getByRole("link", { name: "Archive", exact: true }).click();
  const entry = page.getByRole("article").filter({
    has: page.getByRole("link", { name: "Open networking", exact: true }),
  });
  await expect(entry).toContainText("周同学");
});
