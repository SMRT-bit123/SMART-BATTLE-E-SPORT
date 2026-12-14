import { handleSubmitResult } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleSubmitResult(req, res);
}
