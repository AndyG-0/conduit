import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AuthStatus } from "@conduit/shared";
import { ApiError, authApi } from "./api-client";
import { renderAuthView } from "./auth-view";

vi.mock("./api-client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api-client")>();
  return {
    ...actual,
    authApi: {
      status: vi.fn(),
      setup: vi.fn(),
      login: vi.fn(),
      logout: vi.fn(),
    },
  };
});

const setup = vi.mocked(authApi.setup);
const login = vi.mocked(authApi.login);
const okStatus: AuthStatus = { needsSetup: false, authenticated: true };

let root: HTMLElement;

beforeEach(() => {
  root = document.createElement("div");
  document.body.appendChild(root);
});

afterEach(() => {
  root.remove();
  vi.clearAllMocks();
});

function el<T extends Element>(selector: string): T {
  return root.querySelector<T>(selector)!;
}

/** Types a passphrase and submits the form, then waits for the async
 * submit handler (and its `finally`) to settle. */
async function submit(passphrase: string): Promise<void> {
  el<HTMLInputElement>(".auth-input").value = passphrase;
  el<HTMLFormElement>(".auth-form").dispatchEvent(
    new Event("submit", { cancelable: true }),
  );
  await vi.waitFor(() => {
    expect(el<HTMLButtonElement>(".auth-submit").disabled).toBe(false);
  });
}

describe("renderAuthView", () => {
  it("renders the first-run setup form", () => {
    renderAuthView(root, true, vi.fn());

    expect(el(".auth-copy").textContent).toContain("Set a passphrase");
    expect(el(".auth-submit").textContent?.trim()).toBe("Set passphrase");
    expect(el(".auth-input").getAttribute("autocomplete")).toBe("new-password");
    expect(el<HTMLElement>(".auth-error").hidden).toBe(true);
  });

  it("renders the returning-user login form", () => {
    renderAuthView(root, false, vi.fn());

    expect(el(".auth-copy").textContent).toContain("Enter the passphrase");
    expect(el(".auth-submit").textContent?.trim()).toBe("Log in");
    expect(el(".auth-input").getAttribute("autocomplete")).toBe(
      "current-password",
    );
  });

  it("calls setup (not login) on first run and then onAuthenticated", async () => {
    setup.mockResolvedValue(okStatus);
    const onAuthenticated = vi.fn();
    renderAuthView(root, true, onAuthenticated);

    await submit("correct horse");

    expect(setup).toHaveBeenCalledWith("correct horse");
    expect(login).not.toHaveBeenCalled();
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
  });

  it("calls login (not setup) for a returning user", async () => {
    login.mockResolvedValue(okStatus);
    const onAuthenticated = vi.fn();
    renderAuthView(root, false, onAuthenticated);

    await submit("correct horse");

    expect(login).toHaveBeenCalledWith("correct horse");
    expect(setup).not.toHaveBeenCalled();
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
  });

  it("disables the submit button while the request is in flight", async () => {
    let resolve!: (v: AuthStatus) => void;
    login.mockReturnValue(new Promise((r) => (resolve = r)));
    renderAuthView(root, false, vi.fn());

    el<HTMLInputElement>(".auth-input").value = "correct horse";
    el<HTMLFormElement>(".auth-form").dispatchEvent(
      new Event("submit", { cancelable: true }),
    );
    expect(el<HTMLButtonElement>(".auth-submit").disabled).toBe(true);

    resolve(okStatus);
    await vi.waitFor(() => {
      expect(el<HTMLButtonElement>(".auth-submit").disabled).toBe(false);
    });
  });

  it("shows an ApiError's message, clears and refocuses the input", async () => {
    login.mockRejectedValue(new ApiError(401, "incorrect passphrase"));
    const onAuthenticated = vi.fn();
    renderAuthView(root, false, onAuthenticated);

    await submit("wrong-pass");

    const errorEl = el<HTMLElement>(".auth-error");
    expect(errorEl.hidden).toBe(false);
    expect(errorEl.textContent).toBe("incorrect passphrase");
    expect(el<HTMLInputElement>(".auth-input").value).toBe("");
    expect(document.activeElement).toBe(el(".auth-input"));
    expect(onAuthenticated).not.toHaveBeenCalled();
  });

  it("shows a generic message for a non-API failure", async () => {
    setup.mockRejectedValue(new TypeError("Failed to fetch"));
    renderAuthView(root, true, vi.fn());

    await submit("correct horse");

    expect(el(".auth-error").textContent).toBe("Something went wrong.");
  });

  it("hides a previous error on the next attempt", async () => {
    login.mockRejectedValueOnce(new ApiError(400, "too short"));
    login.mockResolvedValueOnce(okStatus);
    const onAuthenticated = vi.fn();
    renderAuthView(root, false, onAuthenticated);

    await submit("short");
    expect(el<HTMLElement>(".auth-error").hidden).toBe(false);

    await submit("correct horse");
    expect(el<HTMLElement>(".auth-error").hidden).toBe(true);
    expect(onAuthenticated).toHaveBeenCalledTimes(1);
  });
});
