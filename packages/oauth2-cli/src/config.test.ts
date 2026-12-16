import { describe, expect, it } from "vitest";
import { addMissingScopes, assertRequiredScopes } from "./config";
import { providerSchema } from "./schemas";

function createSettings(type: string, scope?: string) {
  return providerSchema.parse({ type, config: { clientId: "client", scope } });
}

describe("provider defaults", () => {
  it("request refresh tokens", () => {
    expect(createSettings("google").config.provider).toEqual({ google: { accessType: "offline" } });
    expect(createSettings("microsoft").config.scope).toBe("openid email offline_access");
  });
});

describe("required scopes", () => {
  it.each([
    ["files", "openid email files"],
    ["files openid", "openid email files"],
    ["email files", "openid email files"],
  ])("completes %j", (scope, expected) => {
    const settings = createSettings("google", scope);
    expect(() => assertRequiredScopes("work", settings)).toThrow("is missing scopes");
    addMissingScopes(settings);
    expect(settings.config.scope).toBe(expected);
    expect(() => assertRequiredScopes("work", settings)).not.toThrow();
  });

  it("accepts profile instead of email", () => {
    const settings = createSettings("google", "openid profile files");
    expect(addMissingScopes(settings)).toEqual([]);
    expect(settings.config.scope).toBe("openid profile files");
  });
});
