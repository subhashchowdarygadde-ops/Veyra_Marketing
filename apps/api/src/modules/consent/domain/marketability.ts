import type { Channel, ConsentBasis, ConsentStatus } from "../../../shared/db-schema.js";

export const CHANNELS: readonly Channel[] = ["email", "sms", "whatsapp"];

export interface ChannelState {
  /** Channel-level marketing consent; not_set when nothing was ever recorded. */
  status: ConsentStatus | "not_set";
  basis: ConsentBasis | null;
  /** The contact has an address for this channel. */
  reachable: boolean;
  /** The address is on the channel's suppression list. */
  suppressed: boolean;
  /** May receive marketing on this channel. */
  marketable: boolean;
}

/**
 * Whether a contact may receive marketing on a channel (J5, PRIVACY_AND_COMPLIANCE.md). VEYRA
 * Marketing is opt-in by default everywhere: a contact without a recorded opt-in is not marketable,
 * whatever the country, so one rule works globally. A suppression always wins over consent.
 */
export function channelState(input: {
  status: ConsentStatus | null;
  basis: ConsentBasis | null;
  reachable: boolean;
  suppressed: boolean;
}): ChannelState {
  const status = input.status ?? "not_set";
  return {
    status,
    basis: status === "opted_in" ? input.basis : null,
    reachable: input.reachable,
    suppressed: input.suppressed,
    marketable: input.reachable && !input.suppressed && status === "opted_in",
  };
}
