import { CLAIM_STATES } from "../hub/claim-resolve.js";
import { DISCLAIMER } from "../disclaimer.js";
import { nextActionsFor } from "./hints.js";

/**
 * Plain labels for claim and verify. This is an explainer. It does not
 * decide a claim, and the shown trust level (code item C2) is not built.
 */
export function trustLevelsDocument(): Record<string, unknown> {
  return {
    readOnly: true,
    disclaimer: DISCLAIMER,
    schema: "sa-node.trust-levels.v1",
    money: "This node does not take payment, hold funds, or sign. A label never moves money.",
    labels: {
      signed:
        "signedMeaning means an allowlisted signer published the row. It is not proof that the business or the player owns the name, and it is not an endorsement.",
      claimed:
        "list_listings sets claimed to true only when an active claim covers that listing. The marker feed does not copy claimed. A missing flag is not a default of unclaimed on the marker; call claim_status.",
      verified:
        "X and Discord on a claim are self-attested, unverified, unless a trusted verifier attestation is current. A shown trustLevel such as multi-stack verified is code item C2 and is not built. Do not invent that label.",
    },
    claimStates: CLAIM_STATES,
    whoCanClaim: {
      player:
        "A player can claim a new listingId on the player stream. It becomes active when the wallet is an unexpired auth key on the named player profile. A curator countersign is not required for that case. A player cannot take over a curator listing that way.",
      business:
        "A business claim on a new or existing listingId becomes active only after curators countersign. The claimant's own signature is not an approval.",
      guild: "A guild claim, new or already listed, becomes active only after curators countersign.",
    },
    whereToLook: {
      listings: "list_listings",
      claims: "claim_status",
      markers: "list_c4_markers does not include claimed or trustLevel",
      people: "/plain/ shows the word claimed on a row with an active claim, and does not print the wallet for that badge",
      collect: "/plain/claim/ collects a player signature and does not publish it",
      spec: "docs/claim-and-verify.md",
    },
    notBuilt: ["c4-anchor coordinates (C1)", "shown trustLevel (C2)"],
    next_actions: nextActionsFor("trust_levels"),
  };
}
