import { handleUpdateRoom } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleUpdateRoom(req, res);
}
