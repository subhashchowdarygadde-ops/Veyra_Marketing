import type { Tx } from "../../../shared/db.js";
import type { SendingStatus } from "../../messaging/index.js";

/** What Home needs from other modules' rules. Wired in app.ts. */
export interface HomePorts {
  /** messaging: the automatic pause and the bounce and complaint rates. */
  sending(tx: Tx, orgId: string): Promise<SendingStatus>;
  /** consent: contacts that may receive email marketing now. */
  marketable(tx: Tx, orgId: string): Promise<number>;
}
