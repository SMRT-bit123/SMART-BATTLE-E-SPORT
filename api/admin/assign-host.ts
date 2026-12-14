import { handleAssignHost } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleAssignHost(req, res);
}
