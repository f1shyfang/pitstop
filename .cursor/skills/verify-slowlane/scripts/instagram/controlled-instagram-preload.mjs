// Keep the matching R2 guard first: Meta delegates all non-Meta traffic to it.
import "./fixture-r2-network-guard.mjs";
import { installControlledInstagramNetwork } from "./controlled-instagram-network.mjs";

installControlledInstagramNetwork();
