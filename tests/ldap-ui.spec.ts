import { expect, test } from "@playwright/test";
import type { SessionUser } from "../src/shared/types.ts";
import {
  browserPassword,
  resetBrowserDatabase,
} from "./fixtures/browser-db.ts";

for (const localAuth of [false, true]) {
  test(`LDAP login and directory-managed profile (local fallback ${localAuth})`, async ({
    page,
  }) => {
    await resetBrowserDatabase();
    let user: SessionUser | null = null;
    let submitted: Record<string, unknown> | null = null;
    let localAttempts = 0;
    // The fixture replaces the directory service, so no real directory
    // credentials or directory access are needed in this browser test.
    await page.route("**/api/auth", (route) =>
      route.fulfill({
        json: {
          user,
          localAuth,
          ldap: true,
          hasLocalPassword: false,
          registration: "closed",
          oidc: null,
          hasUsers: true,
        },
      }),
    );
    await page.route("**/api/auth/login", (route) => {
      localAttempts++;
      return route.fulfill({
        status: 401,
        json: { error: "Unexpected local login" },
      });
    });
    await page.route("**/api/auth/ldap", async (route) => {
      submitted = route.request().postDataJSON();
      // The library requests after sign-in need a valid session on the test server.
      const origin = new URL(route.request().url()).origin;
      const session = await page.request.post(origin + "/api/auth/login", {
        headers: { Origin: origin },
        data: { username: "alice", password: browserPassword },
      });
      expect(session.status()).toBe(200);
      user = (await session.json()).user;
      return route.fulfill({ json: { user } });
    });
    await page.goto("/");
    const directoryName = page.getByLabel("LDAP username", { exact: true });
    const directoryPassword = page.getByLabel("LDAP password", { exact: true });
    await expect(
      page.getByRole("button", { name: /create an account/i }),
    ).toHaveCount(0);
    const chooseLocal = page.getByRole("button", {
      name: "Use a local Paperclub account",
    });
    if (localAuth) {
      await directoryName.fill("stale-directory-value");
      await directoryPassword.fill("fixture only");
      await chooseLocal.click();
      await expect(page.getByLabel("Password", { exact: true })).toHaveValue(
        "",
      );
      await expect(page.getByLabel("Username", { exact: true })).toHaveValue(
        "",
      );
      await page.getByLabel("Username", { exact: true }).fill("local-member");
      await page
        .getByLabel("Password", { exact: true })
        .fill("another fixture");
      await page.getByRole("button", { name: "Use LDAP instead" }).click();
      await expect(directoryPassword).toHaveValue("");
      await expect(directoryName).toHaveValue("");
    } else {
      await expect(chooseLocal).toHaveCount(0);
    }
    await directoryName.fill("lab-member");
    await directoryPassword.fill("test-directory-fixture");
    await page
      .getByRole("button", { name: "Sign in with LDAP", exact: true })
      .click();
    await page.getByRole("link", { name: "Account settings" }).click();
    await expect(
      page.getByRole("heading", { name: "Profile", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByText(/changes to your profile only apply to Paperclub/i),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Change password" }),
    ).toHaveCount(0);
    expect(submitted).toEqual({
      username: "lab-member",
      password: "test-directory-fixture",
    });
    expect(localAttempts).toBe(0);
  });
}

test("existing local member explicitly links a directory identity", async ({
  page,
}) => {
  let linked = false;
  let payload: Record<string, unknown> | null = null;
  await page.route("**/api/auth", (route) =>
    route.fulfill({
      json: {
        user: {
          id: "existing-member",
          username: "local-member",
          displayName: "Local Member",
          role: "member",
          mustChangePassword: false,
        },
        localAuth: true,
        ldap: true,
        hasLocalPassword: true,
        ldapLinked: linked,
        registration: "closed",
        oidc: null,
        hasUsers: true,
      },
    }),
  );
  await page.route("**/api/account/link-ldap", (route) => {
    payload = route.request().postDataJSON();
    linked = true;
    return route.fulfill({ json: { ok: true } });
  });
  await page.goto("/#account");
  const form = page.getByRole("region", { name: "Link LDAP account" });
  await form.getByLabel("Current Paperclub password").fill("local-fixture");
  await form.getByLabel("LDAP username").fill("different-lab-name");
  await form.getByLabel("LDAP password").fill("directory-fixture");
  await form.getByRole("button", { name: "Link LDAP account" }).click();
  await expect(page.getByText(/LDAP account linked/)).toBeVisible();
  await expect(form).toHaveCount(0);
  expect(payload).toEqual({
    currentPassword: "local-fixture",
    username: "different-lab-name",
    password: "directory-fixture",
  });
});
