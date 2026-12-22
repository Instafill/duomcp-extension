// An error whose message is meant for the agent and the user (sent back as the tool's error text).
import type { PackManifest } from "@duomcp/recipe";
export class ToolError extends Error {}
export const signInText = (pack: Pick<PackManifest, "name">) => "You're signed out of " + pack.name + " in this browser. Sign in to " + pack.name + " in this browser, then try again.";
