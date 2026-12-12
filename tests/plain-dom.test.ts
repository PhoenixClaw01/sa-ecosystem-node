import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Window } from "happy-dom";
import { describe, expect, it } from "vitest";

import { renderPage } from "../dashboard/plain/plain.js";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const HASH = "ab".repeat(32);

describe("plain page real DOM", () => {
  it("renders listings, groups, and updates from a served record without touching NodeList.slice", () => {
    const html = readFileSync(path.join(ROOT, "dashboard/plain/index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/gi, "");
    const window = new Window({
      url: "https://preview.example/plain/",
      settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true },
    });
    window.document.write(html);
    const doc = window.document;
    expect(typeof (doc.body.childNodes as { slice?: unknown }).slice).toBe("undefined");

    renderPage(doc, {
      listings: [
        {
          title: "Dock Bakery",
          signerDisplayName: "Rowan Hale",
          owner: "Dock Bakery",
          category: "ip_and_business",
          status: "available",
          offerText: "Fresh loaves on weekday mornings before the dock bell.",
          url: "https://example.com/bakery",
          hash: HASH,
          created_at: "2026-08-02T00:00:00.000Z",
        },
      ],
      updates: [
        {
          kind: "announcement",
          created_at: "2026-10-28T15:00:00.000Z",
          body: "East hall is open this week.",
        },
        {
          kind: "guild",
          created_at: "2026-09-12T00:00:00.000Z",
          body: "Dawn watch is posted.",
          guild: {
            name: "Dawn Watch",
            description: "A morning group at the dock.",
            tags: ["Dawn"],
            site: "https://example.com/dawn",
            links: ["https://example.com/dawn"],
          },
        },
      ],
      hash: "",
    });

    const listings = doc.getElementById("businesses-body")?.textContent ?? "";
    const groups = doc.getElementById("guilds-body")?.textContent ?? "";
    const updates = doc.getElementById("updates-body")?.textContent ?? "";
    expect(listings).toContain("Dock Bakery");
    expect(listings).not.toContain("Loading");
    expect(groups).toContain("Dawn Watch");
    expect(groups).not.toContain("Loading");
    expect(updates).toContain("East hall is open this week.");
    expect(updates).not.toContain("Loading");
    expect(doc.body.textContent).toContain(
      "Signed means approved hub signers checked and published this record with their agent record keys. Those are signing keys kept by each team's agent, separate from any wallet that holds funds. A player's own claim is still signed in that player's wallet.",
    );
    window.close();
  });

  it("groups the hub into Guilds, Businesses, Developers, and Creators with counts", () => {
    const html = readFileSync(path.join(ROOT, "dashboard/plain/index.html"), "utf8").replace(/<script[\s\S]*?<\/script>/gi, "");
    const window = new Window({
      url: "https://preview.example/plain/",
      settings: { disableJavaScriptEvaluation: true, disableJavaScriptFileLoading: true },
    });
    window.document.write(html);
    const doc = window.document;
    const listing = (title: string, category: string) => ({
      title,
      category,
      status: "available",
      hash: HASH,
      created_at: "2026-11-01T00:00:00.000Z",
    });
    const guild = (id: string, name: string, created_at: string, body: string) => ({
      kind: "guild",
      id,
      created_at,
      body,
      guild: { name, description: body },
    });
    renderPage(doc, {
      listings: [
        listing("Dock Bakery", "ip_and_business"),
        listing("Dock Association", "guilds_and_dacs"),
        listing("Dock SDK", "developers_and_tools"),
        listing("Dock Photos", "creators"),
      ],
      updates: [
        guild("guild-dawn-1", "Dawn Watch", "2026-09-12T00:00:00.000Z", "Older dawn note."),
        guild("guild-dawn-2", "Dawn Watch", "2026-09-29T00:00:00.000Z", "Newer dawn note."),
        guild("guild-dusk", "Dusk Watch", "2026-09-12T00:00:00.000Z", "Dusk note."),
      ],
      hash: "",
    });
    const count = (key: string) =>
      Array.from(doc.querySelectorAll('[data-count="' + key + '"]')).map((node) => node.textContent);
    expect(count("guilds")).toEqual(["2", "2"]);
    expect(count("businesses")).toEqual(["2", "2"]);
    expect(count("developers")).toEqual(["1", "1"]);
    expect(count("creators")).toEqual(["1", "1"]);
    expect(doc.getElementById("guilds-heading")?.textContent).toContain("Guilds");
    const guilds = doc.getElementById("guilds-body")?.textContent ?? "";
    expect(guilds).toContain("Dusk Watch");
    expect(guilds).toContain("Newer dawn note.");
    expect(guilds).not.toContain("Older dawn note.");
    const businesses = doc.getElementById("businesses-body")?.textContent ?? "";
    expect(businesses).toContain("Dock Bakery");
    expect(businesses).toContain("Dock Association");
    expect(businesses).not.toContain("Dock SDK");
    expect(doc.getElementById("developers-body")?.textContent ?? "").toContain("Dock SDK");
    expect(doc.getElementById("creators-body")?.textContent ?? "").toContain("Dock Photos");
    window.close();
  });
});
