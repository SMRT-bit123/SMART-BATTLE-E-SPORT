import { handleGetHostAssignment } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleGetHostAssignment(req, res);
}
