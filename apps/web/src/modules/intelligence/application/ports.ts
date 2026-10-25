export type TrustedWorkspace = {
  workspaceId: string;
  userId: string;
  role: "member" | "owner";
};
export type IntelligencePorts = {
  /** Identity resolves Clerk + membership and owns the shared transaction/lock. */
  withWorkspace<T>(
    workspaceId: string,
    required: "member" | "owner",
    run: (context: TrustedWorkspace, tx: unknown) => Promise<T>,
  ): Promise<T>;
  /** Returns false until the finalized Identity exports are connected. */
  readonly ready: boolean;
};

export const unavailablePorts: IntelligencePorts = {
  ready: false,
  async withWorkspace() {
    throw new Error("identity_runtime_unavailable");
  },
};
