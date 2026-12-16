import { afterEach, describe, expect, it, vi } from "vitest";

afterEach(() => { vi.unstubAllEnvs(); vi.resetModules(); });

describe("rulesVersion", () => {
  it("is v1 with no release set", async () => {
    const { REALMS } = await import("./realms");
    expect(REALMS.radio).toMatch(/\/radio\/v1$/);
  });
  it("switches to the release at its takeover time, not before", async () => {
    vi.stubEnv("VITE_RULES_VERSION", "v2");
    vi.stubEnv("VITE_RULES_FROM", "1791762213");
    const { rulesVersion } = await import("./realms");
    expect(rulesVersion(1791762212)).toBe("v1");
    expect(rulesVersion(1791762213)).toBe("v2");
  });
  it("is the release at once with no takeover time", async () => {
    vi.stubEnv("VITE_RULES_VERSION", "v2");
    const { REALMS } = await import("./realms");
    expect(REALMS.catalog).toMatch(/\/catalog\/v2$/);
    expect(REALMS.data).toMatch(/\/data$/);
  });
});

describe("import.meta.env", () => {
  // Reading import.meta.env whole (or by a computed name) makes Vite inline every VITE_* variable
  // of the build into the bundle, secrets set by mistake included: only import.meta.env.<NAME>.
  // A quick look at the sources; the proof is the built bundle: npm run check:bundle (scripts/check-bundle.sh).
  // Comments out, not a URL's "//" (a "//" inside other strings still cuts the line: the bundle check catches that).
  const uncomment = (code: string) => code.replace(/\/\*[\s\S]*?\*\/|(^|\s)\/\/.*$/gm, "$1");
  it("drops comments, not what follows a URL", () => {
    expect(uncomment('const u = "https://x"; f(import.meta.env); // a note')).toBe('const u = "https://x"; f(import.meta.env); ');
  });
  it("is read by full name only", async () => {
    const { readdir, readFile } = await import("node:fs/promises");
    const files = (await readdir(".", { recursive: true })).filter((f) => /^(src|netlify)\/.*\.(ts|tsx|mts)$/.test(f) && !f.includes(".test."));
    for (const f of files) {
      const code = uncomment(await readFile(f, "utf8"));
      expect(code.match(/import\.meta\.env(?!\.(VITE_\w|PROD\b|DEV\b|MODE\b))/g) ?? [], f).toEqual([]);
    }
  });
});
