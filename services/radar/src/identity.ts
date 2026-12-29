/** Session identity forwarded by Spawner after it authenticates the browser. */

export interface SessionUser {
  userId: string;
  tenantId: string;
  username: string;
  displayName: string | null;
  role: "user" | "admin";
}
