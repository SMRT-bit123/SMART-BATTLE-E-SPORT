import { handleRevokeModeHosts } from "../../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleRevokeModeHosts(req, res);
}
