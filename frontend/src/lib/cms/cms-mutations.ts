/**
 * Commit 4 — centralized CMS mutation inventory (PURE LOGIC, client-safe).
 *
 * Every CMS state-changing server function MUST enforce, in order:
 *   1. authentication/session
 *   2. capability/role authorization
 *   3. same-origin mutation validation via assertSameOriginForMutation()
 *
 * This inventory is the single source of truth consumed by
 * test/commit4-remediation.test.mjs: the test asserts that the POST exports
 * found in each loader file exactly match this list, so a future mutation
 * handler cannot silently omit the guard without breaking the suite.
 *
 * Scope: CMS state-changing mutations only. Explicitly out of scope:
 * - GET/read-only operations (must remain guard-free).
 * - frontend/src/services/push.loader.ts subscribe/unsubscribePush: Phase 8
 *   non-CMS push subscription transport (no CMS state, no session
 *   capability model); unchanged by this remediation.
 */

export interface CmsMutationInventoryEntry {
  file: string;
  mutations: string[];
  families: string[];
}

export const CMS_MUTATION_INVENTORY: CmsMutationInventoryEntry[] = [
  {
    file: "../src/lib/cms/bulk-admin.loader.ts",
    mutations: ["bulkSetContentStatus", "deleteAdminDraftContent", "bulkDeleteDraftContent"],
    families: [
      "bulk lifecycle transitions",
      "bounded cross-page id resolution",
      "per-record outcome reporting",
      "permanent draft deletion",
      "bulk permanent deletion",
      "deletability policy enforcement",
    ],
  },
  {
    file: "../src/lib/cms/articles-admin.loader.ts",
    mutations: [
      "createAdminArticle",
      "saveAdminArticleBody",
      "publishAdminArticle",
      "createAdminCategory",
      "createAdminTag",
      "setAdminArticleRefs",
      "setAdminArticleRelated",
      "setAdminArticleTags",
      "previewAdminArticle",
    ],
    families: [
      "create",
      "update",
      "publish/unpublish",
      "translation changes",
      "relation changes",
      "media association changes",
      "preview token issuance",
    ],
  },
  {
    file: "../src/lib/cms/heroes-admin.loader.ts",
    mutations: [
      "createAdminHero",
      "updateAdminHero",
      "deleteAdminAbility",
      "upsertAdminHeroPerkIcon",
      "publishAdminContent",
      "upsertAdminTranslation",
      "assignAdminHeroPerk",
    ],
    families: [
      "create",
      "update",
      "delete",
      "media association changes",
      "publish/unpublish",
      "translation changes",
    ],
  },
  {
    file: "../src/lib/cms/loadouts-admin.loader.ts",
    mutations: [
      "createAdminLoadout",
      "updateAdminLoadout",
      "setAdminLoadoutHeroes",
      "setAdminLoadoutTeamPerk",
      "setAdminLoadoutSchematics",
      "upsertAdminAbility",
    ],
    families: ["create", "update", "attach/detach", "relation changes"],
  },
  {
    file: "../src/lib/cms/schematics-admin.loader.ts",
    mutations: [
      "createAdminWeapon",
      "updateAdminWeapon",
      "createAdminTrap",
      "updateAdminTrap",
      "createAdminPerk",
      "updateAdminPerk",
      "upsertAdminPerkTranslation",
      "createAdminSchematic",
      "updateAdminSchematic",
      "setAdminSchematicPerks",
      "publishAdminInventoryContent",
    ],
    families: [
      "create",
      "update",
      "publish/unpublish",
      "translation changes",
      "attach/detach",
      "relation changes",
    ],
  },
  {
    // Media lifecycle. Every entry is a DISTINCT operation: registration
    // creates the CMS row for an object that already exists in R2 (no upload),
    // a metadata edit touches D1 only (no object rewrite), "remove from CMS"
    // tombstones WITHOUT deleting bytes, and the two delete entries are the
    // only ones that destroy an object in the bucket. They are separate
    // handlers on purpose — a tombstone must never be reported as a physical
    // deletion.
    file: "../src/lib/cms/media-admin.loader.ts",
    mutations: [
      "uploadAdminMedia",
      "registerR2MediaObjects",
      "updateAdminMediaMetadata",
      "removeAdminMediaFromCms",
      "restoreAdminMedia",
      "deleteAdminMedia",
      "deleteAdminMediaObject",
    ],
    families: [
      "create",
      "create",
      "update",
      "delete",
      "update",
      "delete",
      "delete",
      "media association changes",
      "upload magic-byte validation",
      "reference-aware physical deletion",
    ],
  },
  {
    // Wave 1 — JSON import. One POST, guarded by the same session +
    // capability + same-origin triad as every other CMS mutation; it calls the
    // shared content-create.server.ts service, so it cannot create a record
    // shape the normal create path would refuse.
    file: "../src/lib/cms/import-admin.loader.ts",
    mutations: ["importAdminObjects"],
    families: ["create", "bulk create", "validation", "rollback"],
  },
  {
    file: "../src/lib/cms/admin.loader.ts",
    mutations: ["adminLogin", "adminLogout", "sendTestPush", "sendIsolatedTestMission"],
    families: [
      "session issuance",
      "session revocation",
      "login throttle",
      "diagnostic push send",
      "isolated mission pipeline test",
    ],
  },
];

export function allCmsMutationNames(): string[] {
  return CMS_MUTATION_INVENTORY.flatMap((entry) => entry.mutations);
}
