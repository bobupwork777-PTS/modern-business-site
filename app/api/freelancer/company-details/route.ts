import type { NextRequest } from "next/server";
import { companyDetails } from "@/lib/companyDetails";

export function POST(req: NextRequest) {
    return companyDetails(req, "/freelancer/freelancer-jobs");
}
