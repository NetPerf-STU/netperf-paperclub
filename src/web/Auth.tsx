import { useState, type FormEvent } from "react";
import type { SessionUser } from "../shared/types.ts";
import {
  minPasswordLength,
  maxPasswordLength,
  passwordRequirement,
} from "../shared/password.ts";
import { api, useAction } from "./api.ts";
import { Notice } from "./ui.tsx";
import { Brand } from "./Brand.tsx";
export interface AuthState {
  user: SessionUser | null;
  localAuth: boolean;
  ldap: boolean;
  ldapLinked: boolean;
  hasLocalPassword: boolean;
  registration: "invite" | "open" | "closed";
  oidc: { label: string } | null;
  hasUsers: boolean;
}
const mismatchMessage = "Passwords do not match.";

function ConfirmPassword({
  value,
  onChange,
}: {
  value: string;
  onChange: (value: string) => void;
}) {
  return (
    <label className="field">
      <span>Confirm password</span>
      <input
        required
        type="password"
        autoComplete="new-password"
        maxLength={maxPasswordLength}
        value={value}
        onChange={(e) => onChange(e.target.value)}
      />
    </label>
  );
}

export function AuthScreen({
  config,
  onLogin,
}: {
  config: AuthState;
  onLogin: (user: SessionUser, hasLocalPassword: boolean) => void;
}) {
  const [directory, setDirectory] = useState(config.ldap),
    [register, setRegister] = useState(false),
    [username, setUsername] = useState(""),
    [password, setPassword] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [name, setName] = useState(""),
    [invitation, setInvitation] = useState("");
  const action = useAction();
  function submit(e: FormEvent) {
    e.preventDefault();
    void action.run(async () => {
      if (register && confirmation !== password)
        throw new Error(mismatchMessage);
      const result = await api<{ user: SessionUser }>(
        `/auth/${directory ? "ldap" : register ? "register" : "login"}`,
        "POST",
        {
          username,
          password,
          ...(register && { displayName: name }),
          ...(register && config.registration === "invite" && { invitation }),
        },
      );
      setPassword("");
      setConfirmation("");
      onLogin(result.user, !directory);
    });
  }
  return (
    <div className="auth-shell">
      <section className="auth-intro">
        <Brand />
        <div>
          <h1>
            Read. Think.
            <br />
            Connect.
          </h1>
          <p>A research library from NetPerf.</p>
        </div>
        <span className="auth-foot">NetPerf Research Group</span>
      </section>
      <main className="auth-panel">
        <div className="auth-form">
          <h2>
            {directory
              ? "Sign in with LDAP"
              : register
                ? "Join the conversation"
                : config.ldap
                  ? "Local Paperclub sign-in"
                  : "Sign in to your library"}
          </h2>
          {directory && (
            <p className="hint">
              Use your NetPerf directory account. No Paperclub registration is
              needed.
            </p>
          )}
          {!config.hasUsers && !directory && config.localAuth && (
            <Notice>
              No accounts yet. The server operator can initialize the admin
              account with <code>npm run init</code>.
            </Notice>
          )}
          <Notice>{action.error}</Notice>
          {(directory || config.localAuth) && (
            <form key={directory ? "ldap" : "local"} onSubmit={submit}>
              <label className="field">
                <span>
                  {directory
                    ? "LDAP username"
                    : register
                      ? "Username (public handle)"
                      : "Username"}
                </span>
                <input
                  required
                  autoComplete={
                    directory
                      ? "section-ldap username"
                      : "section-paperclub username"
                  }
                  value={username}
                  onChange={(e) => setUsername(e.target.value)}
                />
              </label>
              {register && (
                <label className="field">
                  <span>Display name</span>
                  <input
                    required
                    maxLength={80}
                    autoComplete="nickname"
                    value={name}
                    onChange={(e) => setName(e.target.value)}
                  />
                </label>
              )}
              <label className="field">
                <span>{directory ? "LDAP password" : "Password"}</span>
                <input
                  required
                  type="password"
                  autoComplete={
                    directory
                      ? "section-ldap current-password"
                      : register
                        ? "new-password"
                        : "section-paperclub current-password"
                  }
                  minLength={register ? minPasswordLength : undefined}
                  maxLength={directory ? undefined : maxPasswordLength}
                  value={password}
                  onChange={(e) => {
                    setPassword(e.target.value);
                    if (action.error === mismatchMessage) action.clear();
                  }}
                />
              </label>
              {register && (
                <>
                  <p className="hint">
                    {passwordRequirement} A passphrase works well.
                  </p>
                  <ConfirmPassword
                    value={confirmation}
                    onChange={(value) => {
                      setConfirmation(value);
                      if (action.error === mismatchMessage) action.clear();
                    }}
                  />
                </>
              )}
              {register && config.registration === "invite" && (
                <label className="field">
                  <span>Invitation code</span>
                  <input
                    required
                    value={invitation}
                    onChange={(e) => setInvitation(e.target.value)}
                  />
                </label>
              )}
              <button className="primary full" disabled={action.busy}>
                {action.busy
                  ? "Please wait…"
                  : register
                    ? "Create account"
                    : directory
                      ? "Sign in with LDAP"
                      : "Sign in"}
              </button>
            </form>
          )}
          {config.ldap && config.localAuth && (
            <button
              type="button"
              className="text-button auth-toggle"
              disabled={action.busy}
              onClick={() => {
                setUsername("");
                setPassword("");
                setConfirmation("");
                setInvitation("");
                setName("");
                setRegister(false);
                action.clear();
                setDirectory(!directory);
              }}
            >
              {directory ? "Use a local Paperclub account" : "Use LDAP instead"}
            </button>
          )}
          {!directory &&
            config.localAuth &&
            config.registration !== "closed" && (
              <button
                className="text-button auth-toggle"
                onClick={() => {
                  setRegister(!register);
                  setPassword("");
                  setConfirmation("");
                  action.clear();
                }}
              >
                {register
                  ? "Already a member? Sign in"
                  : config.registration === "invite"
                    ? "Have an invitation? Create an account"
                    : "Create an account"}
              </button>
            )}
          {config.oidc && (
            <div className="oidc-box">
              {config.registration === "invite" && !register && (
                <label className="field">
                  <span>Invitation code (new members only)</span>
                  <input
                    value={invitation}
                    onChange={(e) => setInvitation(e.target.value)}
                  />
                </label>
              )}
              <button
                className="full"
                disabled={action.busy}
                onClick={() =>
                  void action.run(async () => {
                    const result = await api<{ url: string }>(
                      "/auth/oidc/start",
                      "POST",
                      config.registration === "invite" ? { invitation } : {},
                    );
                    window.location.assign(result.url);
                  })
                }
              >
                {config.oidc.label}
              </button>
            </div>
          )}
          <p className="hint">
            {directory
              ? "For LDAP access or a password reset, contact your directory administrator."
              : "Need access or a password reset? Contact the server operator."}
          </p>
        </div>
      </main>
    </div>
  );
}
function ProfileForm({
  localSignIn,
  user,
  onSaved,
}: {
  localSignIn: boolean;
  user: SessionUser;
  onSaved: (user: SessionUser) => void;
}) {
  const [username, setUsername] = useState(user.username);
  const [displayName, setDisplayName] = useState(user.displayName);
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const changed =
    username.trim().toLowerCase() !== user.username ||
    displayName.trim() !== user.displayName;
  return (
    <section className="panel" aria-labelledby="profile-heading">
      <h2 id="profile-heading">Profile</h2>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setSaved(false);
          void action.run(async () => {
            const result = await api<{ user: SessionUser }>(
              "/account/profile",
              "PATCH",
              {
                ...(username.trim().toLowerCase() !== user.username && {
                  username: username.trim(),
                }),
                ...(displayName.trim() !== user.displayName && {
                  displayName: displayName.trim(),
                }),
              },
            );
            setUsername(result.user.username);
            setDisplayName(result.user.displayName);
            setSaved(true);
            onSaved(result.user);
          });
        }}
      >
        <label className="field">
          <span>Username</span>
          <input
            required
            minLength={3}
            maxLength={32}
            autoComplete="username"
            spellCheck={false}
            autoCapitalize="none"
            readOnly={user.username === "admin"}
            disabled={action.busy}
            aria-describedby="profile-username-hint"
            value={username}
            onChange={(event) => {
              setUsername(event.target.value);
              setSaved(false);
              action.clear();
            }}
          />
        </label>
        <p className="hint" id="profile-username-hint">
          {user.username === "admin"
            ? "The built-in admin username cannot be changed."
            : localSignIn
              ? "Your sign-in name and public handle. Use 3–32 letters, numbers, underscores or hyphens; start with a letter or number."
              : "This is your public Paperclub handle. Changes to your profile only apply to Paperclub, not your organization’s sign-in account."}
        </p>
        <label className="field">
          <span>Display name</span>
          <input
            required
            maxLength={80}
            autoComplete="nickname"
            value={displayName}
            disabled={action.busy}
            onChange={(event) => {
              setDisplayName(event.target.value);
              setSaved(false);
              action.clear();
            }}
          />
        </label>
        <Notice>{action.error}</Notice>
        {saved && (
          <p className="success" role="status">
            Profile saved.
          </p>
        )}
        <button className="primary" disabled={action.busy || !changed}>
          {action.busy ? "Saving…" : "Save profile"}
        </button>
      </form>
    </section>
  );
}

function LinkLdapForm({ onLinked }: { onLinked: () => void }) {
  const [uid, setUid] = useState("");
  const [localPassword, setLocalPassword] = useState("");
  const [ldapPassword, setLdapPassword] = useState("");
  const action = useAction();
  return (
    <section className="panel" aria-labelledby="link-ldap-heading">
      <h2 id="link-ldap-heading">Link LDAP account</h2>
      <p>
        Link your directory login to this Paperclub account to keep your
        existing files and presentations.
      </p>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void action.run(async () => {
            try {
              await api("/account/link-ldap", "POST", {
                currentPassword: localPassword,
                username: uid,
                password: ldapPassword,
              });
              onLinked();
            } finally {
              setLocalPassword("");
              setLdapPassword("");
            }
          });
        }}
      >
        <fieldset className="sharing-form-fields" disabled={action.busy}>
          <label className="field">
            <span>Current Paperclub password</span>
            <input
              required
              type="password"
              autoComplete="section-paperclub current-password"
              value={localPassword}
              onChange={(e) => setLocalPassword(e.target.value)}
            />
          </label>
          <label className="field">
            <span>LDAP username</span>
            <input
              required
              autoComplete="section-ldap username"
              spellCheck={false}
              autoCapitalize="none"
              value={uid}
              onChange={(e) => setUid(e.target.value)}
            />
          </label>
          <label className="field">
            <span>LDAP password</span>
            <input
              required
              type="password"
              autoComplete="section-ldap current-password"
              value={ldapPassword}
              onChange={(e) => setLdapPassword(e.target.value)}
            />
          </label>
          <Notice>{action.error}</Notice>
          <button type="submit" className="primary">
            {action.busy ? "Linking…" : "Link LDAP account"}
          </button>
        </fieldset>
      </form>
    </section>
  );
}

export function AccountPage({
  config,
  onUpdated,
}: {
  config: AuthState;
  onUpdated: (user?: SessionUser) => void;
}) {
  const action = useAction(),
    [current, setCurrent] = useState(""),
    [next, setNext] = useState(""),
    [confirmation, setConfirmation] = useState(""),
    [done, setDone] = useState(false);
  return (
    <div className="narrow">
      <div className="page-heading">
        <div>
          <div className="eyebrow">Your account</div>
          <h1>{config.user?.displayName}</h1>
          <p>@{config.user?.username}</p>
        </div>
      </div>
      {config.user && !config.user.mustChangePassword && (
        <ProfileForm
          key={config.user.id}
          localSignIn={config.localAuth && config.hasLocalPassword}
          user={config.user}
          onSaved={onUpdated}
        />
      )}
      <Notice>{action.error}</Notice>
      {config.user?.mustChangePassword && (
        <p className="hint">Change your initial password to continue.</p>
      )}
      {done && (
        <p role="status" className="success">
          Password updated. Other sessions have been signed out.
        </p>
      )}
      {config.localAuth && config.hasLocalPassword && (
        <section className="panel">
          <h2>Change password</h2>
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setDone(false);
              void action.run(async () => {
                if (confirmation !== next) throw new Error(mismatchMessage);
                await api("/auth/password", "POST", {
                  currentPassword: current,
                  password: next,
                });
                setCurrent("");
                setNext("");
                setConfirmation("");
                setDone(true);
                onUpdated();
              });
            }}
          >
            <label className="field">
              <span>Current password</span>
              <input
                type="password"
                required
                value={current}
                onChange={(e) => setCurrent(e.target.value)}
                autoComplete="current-password"
              />
            </label>
            <label className="field">
              <span>New password</span>
              <input
                type="password"
                required
                minLength={minPasswordLength}
                maxLength={maxPasswordLength}
                value={next}
                onChange={(e) => {
                  setNext(e.target.value);
                  if (action.error === mismatchMessage) action.clear();
                }}
                autoComplete="new-password"
              />
            </label>
            <ConfirmPassword
              value={confirmation}
              onChange={(value) => {
                setConfirmation(value);
                if (action.error === mismatchMessage) action.clear();
              }}
            />
            <button disabled={action.busy} className="primary">
              Update password
            </button>
          </form>
        </section>
      )}
      {config.ldap && config.ldapLinked && (
        <p className="hint">
          LDAP account linked. Use your directory username and password for LDAP
          sign-in.
        </p>
      )}
      {config.ldap &&
        !config.ldapLinked &&
        config.localAuth &&
        config.hasLocalPassword &&
        !config.user?.mustChangePassword && (
          <LinkLdapForm onLinked={() => onUpdated()} />
        )}
      {config.oidc && !config.user?.mustChangePassword && (
        <section className="panel">
          <h2>Connected sign-in</h2>
          <p>
            Link your organization identity to this account. Your folders and
            progress stay with you.
          </p>
          <button
            disabled={action.busy}
            onClick={() =>
              void action.run(async () => {
                const result = await api<{ url: string }>(
                  "/auth/oidc/start",
                  "POST",
                  { link: true },
                );
                window.location.assign(result.url);
              })
            }
          >
            Link {config.oidc.label}
          </button>
        </section>
      )}
    </div>
  );
}
