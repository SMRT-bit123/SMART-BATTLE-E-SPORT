import { handleReviewResult } from "../lib/hostService.js";

export default async function handler(req: any, res: any) {
  return handleReviewResult(req, res);
}
