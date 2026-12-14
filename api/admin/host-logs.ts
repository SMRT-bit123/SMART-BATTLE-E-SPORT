import { handleGetHostLogs } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleGetHostLogs(req, res);
}
