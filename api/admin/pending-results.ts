import { handleGetPendingResults } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleGetPendingResults(req, res);
}
