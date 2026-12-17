import { NextRequest, NextResponse } from "next/server";
import { timingSafeEqual } from "node:crypto";
import { upworkGraphQL, isUpworkReauthError } from "@/lib/upwork";

export const runtime = "nodejs";

export const dynamic = "force-dynamic";
const PAGE_SIZE = 50;
const MAX_RESULTS = 5000;
const CACHE_TTL = 60 * 1000;

const QUERY = `
query SearchJobs(
  $filter: MarketplaceJobPostingsSearchFilter
  $type: MarketplaceJobPostingSearchType
  $sort: [MarketplaceJobPostingSearchSortAttribute]
){
  marketplaceJobPostingsSearch(
    marketPlaceJobFilter:$filter
    searchType:$type
    sortAttributes:$sort
  ){
    totalCount
    edges{
      cursor
      node{
        id
        title
        description
        ciphertext
        applied
        premium
        publishedDateTime
        totalApplicants
        preferredFreelancerLocation
        freelancerClientRelation{
          companyRid
          companyName
          lastContractPlatform
          lastContractRid
          lastContractTitle
        }
        amount{
          rawValue
          displayValue
          currency
        }
        hourlyBudgetMin{
          rawValue
          displayValue
          currency
        }
        hourlyBudgetMax{
          rawValue
          displayValue
          currency
        }
        client{
          totalFeedback
          totalReviews
          totalHires
          totalPostedJobs
          verificationStatus
          memberSinceDateTime
          totalSpent{
            displayValue
            currency
          }
          location{
            country
            city
            timezone
          }
        }
        job{
          activityStat{
            jobActivity{
              lastClientActivity
              invitesSent
              totalInvitedToInterview
              totalHired
              totalUnansweredInvites
            }
          }
        }
      }
    }
    pageInfo{
      endCursor
      hasNextPage
    }
  }
}
`;

// One upstream page, without per-job qualification requests.
const WATCHLIST_QUERY = `
query SearchWatchlist($filter: MarketplaceJobPostingsSearchFilter, $type: MarketplaceJobPostingSearchType, $sort: [MarketplaceJobPostingSearchSortAttribute]) {
  marketplaceJobPostingsSearch(marketPlaceJobFilter: $filter, searchType: $type, sortAttributes: $sort) {
    totalCount
    edges { cursor node {
      id title description ciphertext publishedDateTime totalApplicants
      amount { rawValue displayValue currency }
      hourlyBudgetMin { rawValue displayValue currency }
      hourlyBudgetMax { rawValue displayValue currency }
      client { verificationStatus totalHires totalSpent { displayValue currency } location { country } }
    } }
    pageInfo { endCursor hasNextPage }
  }
}`;

function authorizedWatchlist(request: NextRequest): boolean {
  const secret = process.env.CRON_SECRET;
  if (!secret) return false;
  const actual = Buffer.from(request.headers.get("authorization") || "");
  const expected = Buffer.from(`Bearer ${secret}`);
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function watchlistPage(request: NextRequest) {
  if (!authorizedWatchlist(request)) return NextResponse.json({ success: false, error: "Unauthorized" }, { status: 401 });
  const params = request.nextUrl.searchParams;
  const term = params.get("skills")?.trim() || "";
  if (!term || term.includes(",")) return NextResponse.json({ success: false, error: "One skill required" }, { status: 400 });
  const first = Math.min(50, Math.max(1, Math.trunc(Number(params.get("first")) || 50)));
  const after = params.get("after") || "0";
  const body: any = await upworkGraphQL(WATCHLIST_QUERY, {
    filter: { pagination_eq: { first, after }, searchExpression_eq: term },
    type: "USER_JOBS_SEARCH", sort: [{ field: "RECENCY" }]
  }, { allowPartialSearch: true });
  const result = body?.data?.marketplaceJobPostingsSearch;
  if (!Array.isArray(result?.edges) || typeof result?.pageInfo?.hasNextPage !== "boolean" ||
      (result.pageInfo.hasNextPage && (!result.pageInfo.endCursor || result.pageInfo.endCursor === after))) {
    throw new Error("Invalid upstream pagination; page retained for retry");
  }
  const valid = result.edges.filter((edge: any) => {
    const n = edge?.node;
    return n?.id && typeof n.title === "string" && typeof n.description === "string" &&
      typeof n.ciphertext === "string" && n.ciphertext && Number.isFinite(Date.parse(n.publishedDateTime));
  });
  // An entirely invalid page must be retried, not silently advanced.
  if ((!valid.length && result.edges.length) || (body.errors?.length && !valid.length)) {
    throw new Error("GraphQL non-nullable records: no usable page data");
  }
  const jobs = valid.map(({node: n}: any) => ({ ...n,
    client: n.client ? { ...n.client, country: n.client.location?.country } : undefined,
    url: /^~[a-zA-Z0-9]+$/.test(n.ciphertext) ? `https://www.upwork.com/jobs/${n.ciphertext}` : undefined
  }));
  return NextResponse.json({ success: true, jobs, total: result.totalCount,
    rawCount: result.edges.length, skippedInvalid: result.edges.length - valid.length,
    partialGraphQL: Boolean(body.errors?.length), pageInfo: result.pageInfo }, { headers: { "Cache-Control": "no-store" } });
}

const JOB_DETAIL_QUERY = `
query JobDetails($id: ID!) {
  marketplaceJobPosting(id:$id) {
    contractorSelection {
      qualification {
        contractorType
        englishProficiency
        hasPortfolio
        hoursWorked
        risingTalent
        jobSuccessScore
        minEarning
      }
      location {
        countries
        states
        areas {
          name
        }
      }
    }
  }
}
`;

type PageInfo = {
  endCursor?: string | null;
  hasNextPage?: boolean;
};

type GraphQLResult = {
  totalCount?: number;
  edges?: any[];
  pageInfo?: PageInfo;
};

type SearchOptions = {
  countries: string[];
  skills: string[];
  budgetMin?: number;
  budgetMax?: number;
  paymentVerified: "all" | "verified" | "unverified";
  applicantMin?: number;
  applicantMax?: number;
  postedDays?: number;
  previousClient: boolean;
};

type CacheEntry = {
  expiresAt: number;
  edges: any[];
  upstreamTotal: number;
};

const globalCache = globalThis as typeof globalThis & {
  __upworkAllJobsCache?: Map<string, CacheEntry>;
};

const allJobsCache =
  globalCache.__upworkAllJobsCache ||
  new Map<string, CacheEntry>();

const qualificationCache =
  new Map<string, any>();
globalCache.__upworkAllJobsCache = allJobsCache;

/* ========================= HELPERS ========================= */

function getErrorMessage(error: unknown) {
  return error instanceof Error
    ? error.message
    : String(error);
}

function isTransformTimeout(error: unknown) {
  return getErrorMessage(error)
    .toLowerCase()
    .includes("transform timeout");
}

async function callUpworkGraphQL(query: string, variables: Record<string, any>) {
  const body: any =
    await upworkGraphQL(
      query,
      variables
    );
  if (Array.isArray(body?.errors) && body.errors.length) {
    const message =
      body.errors
        .map((x: any) => x?.message)
        .filter(Boolean)
        .join(" | ") ||
      "Upwork GraphQL error";
    throw new Error(message);
  }
  return body;
}

function joinLocationNames(values: unknown[]): string | null {
  const names = values
    .filter((value): value is string => typeof value === "string" && value.trim().length > 0)
    .map(value => value.trim());
  return [...new Set(names)].join(", ") || null;
}


async function getPreferredQualifications(jobId:string) {
  if (!jobId) {
    return null;
  }
  if (qualificationCache.has(jobId)) {
    return qualificationCache.get(jobId);
  }
  try {

    // console.log(
    //   "QUALIFICATION ID USED ===",
    //   jobId
    // );
    const response:any =
      await callUpworkGraphQL(
        JOB_DETAIL_QUERY,
        {
          id: jobId
        }
      );
    // console.log(
    //   "JOB DETAIL RESPONSE ===",
    //   JSON.stringify(
    //     response,
    //     null,
    //     2
    //   )
    // );
    const contractorSelection =
      response
        ?.data
        ?.marketplaceJobPosting
        ?.contractorSelection;
    if (!contractorSelection) {
      qualificationCache.set(
        jobId,
        null
      );
      return null;
    }
    const qualification =
      contractorSelection.qualification || {};
    const location =
      contractorSelection.location || {};
   const result = {
    contractorType:
        formatEnum(
            qualification.contractorType
        ),
    englishProficiency:
        formatEnum(
            qualification.englishProficiency
        ),
    hasPortfolio:
        Boolean(
            qualification.hasPortfolio
        ),
    hoursWorked:
        qualification.hoursWorked ?? 0,
    risingTalent:
        Boolean(
            qualification.risingTalent
        ),
    jobSuccessScore:
        qualification.jobSuccessScore ?? null,
    minEarning:
        formatEnum(
            qualification.minEarning
        ),
    location: joinLocationNames([
      ...(location.areas ?? []).map((area: { name?: string | null }) => area?.name),
      ...(location.countries ?? []),
      ...(location.states ?? [])
    ])

};
    qualificationCache.set(
      jobId,
      result
    );
    return result;
  } catch(error:any) {
    console.error(
      "QUALIFICATION ERROR ===",
      error?.message || error
    );
    return null;
  }
}

function formatEnum(
  value?: string | null
) {
  if (!value)
    return null;
  return value
    .replaceAll("_", " ")
    .toLowerCase()
    .replace(
      /\b\w/g,
      char => char.toUpperCase()
    );
}

function formatMemberSince(date?: string | null) {
  if (!date) return null;
  const value = new Date(date);
  if (isNaN(value.getTime()))
    return null;
  return value.toLocaleDateString(
    "en-US",
    {
      month: "short",
      day: "numeric",
      year: "numeric"
    }
  );
}

function isVerifiedStatus(status?: string) {
  if (!status) return false;
  const value = status.toLowerCase();
  if (value.includes("unverified"))
    return false;
  return (
    value.includes("verified") ||
    value.includes("true")
  );
}

function moneyToNumber(money: any):
  number | undefined {
  if (!money) return undefined;
  const raw = Number(money.rawValue);
  if (Number.isFinite(raw))
    return raw;
  const match =
    String(money.displayValue ?? "")
      .replace(/,/g, "")
      .match(/-?\d+(?:\.\d+)?/);
  if (!match) return undefined;
  const value = Number(match[0]);
  return Number.isFinite(value)
    ? value
    : undefined;
}

function getJobBudgetRange(job: any) {
  const hourlyMin =
    moneyToNumber(job?.hourlyBudgetMin);
  const hourlyMax =
    moneyToNumber(job?.hourlyBudgetMax);
  if (
    hourlyMin !== undefined ||
    hourlyMax !== undefined
  ) {
    return {
      min: hourlyMin ?? hourlyMax,
      max: hourlyMax ?? hourlyMin
    };
  }
  const fixed =
    moneyToNumber(job?.amount);
  if (fixed !== undefined) {
    return {
      min: fixed,
      max: fixed
    };
  }
  return {
    min: undefined,
    max: undefined
  };
}

function isWithinBudget(
  job: any,
  min?: number,
  max?: number
) {
  if (
    min === undefined &&
    max === undefined
  ) return true;
  const range =
    getJobBudgetRange(job);
  if (
    range.min === undefined ||
    range.max === undefined
  ) return false;
  if (
    min !== undefined &&
    range.max < min
  ) return false;
  if (
    max !== undefined &&
    range.min > max
  ) return false;
  return true;
}

function isWithinPostedDays(
  value?: string,
  days?: number
) {
  if (!days) return true;
  if (!value) return false;
  const timestamp =
    new Date(value).getTime();
  if (Number.isNaN(timestamp))
    return false;
  return timestamp >=
    Date.now() -
    days * 86400000;
}

function normalizeCountry(value?: string) {
  return String(value || "")
    .trim()
    .toLowerCase();
}

function matchesAllFilters(
  edge: any,
  options: SearchOptions
) {
  const job = edge?.node;
  if (!job?.id) return false;
  // COUNTRY FILTER
  if (options.countries.length) {
    const jobCountry =
      normalizeCountry(
        job.client?.location?.country
      );
    const selected =
      options.countries.map(normalizeCountry);
    if (!selected.includes(jobCountry))
      return false;
  }
  // ADD SKILLS FILTER HERE
  if (options.skills.length) {
    const text =
      `${job.title || ""} ${job.description || ""}`
        .toLowerCase();
    const matched =
      options.skills.some(skill =>
        text.includes(
          skill.toLowerCase()
        )
      );
    if (!matched)
      return false;
  }
  // BUDGET FILTER
  if (
    !isWithinBudget(
      job,
      options.budgetMin,
      options.budgetMax
    )
  ) {
    return false;
  }
  // APPLICANTS FILTER
  const applicants =
    Number(job.totalApplicants || 0);
  if (
    options.applicantMin !== undefined &&
    applicants < options.applicantMin
  ) {
    return false;
  }
  if (
    options.applicantMax !== undefined &&
    applicants > options.applicantMax
  ) {
    return false;
  }
  // PAYMENT VERIFIED FILTER
  const verified =
    isVerifiedStatus(
      job.client?.verificationStatus
    );
  if (
    options.paymentVerified === "verified" &&
    !verified
  ) {
    return false;
  }
  if (
    options.paymentVerified === "unverified" &&
    verified
  ) {
    return false;
  }
  // POSTED TIME FILTER
  if (
    !isWithinPostedDays(
      job.publishedDateTime,
      options.postedDays
    )
  ) {
    return false;
  }
  return true;
}

/* ========================= UPWORK FETCH ========================= */

async function fetchBatch(
  searchExpression: string,
  first: number,
  after: string,
  previousClientsOnly = false
): Promise<GraphQLResult> {
  const filter: Record<string, unknown> = {
    pagination_eq: {
      first,
      after
    }
  };
  if (previousClientsOnly) filter.previousClients_eq = true;
  if (searchExpression.trim()) {
    filter.searchExpression_eq =
      searchExpression.trim();
  }
  const variables = {
    filter,
    type: "USER_JOBS_SEARCH",
    sort: [
      { field: "RECENCY" }
    ]
  };
  const body = await callUpworkGraphQL(QUERY, variables);
  const result = body?.data?.marketplaceJobPostingsSearch;
  if (!result) {
    throw new Error(
      "marketplaceJobPostingsSearch returned no result."
    );
  }
  // console.log("RAW JOB NODE:",
  //   JSON.stringify(
  //     result.edges?.[0]?.node,
  //     null,
  //     2
  //   )
  // );
  return result;
}

async function fetch50Jobs(
  searchExpression: string,
  after: string,
  previousClientsOnly = false
): Promise<GraphQLResult> {
  try {
    return await fetchBatch(
      searchExpression,
      PAGE_SIZE,
      after, previousClientsOnly
    );
  } catch (error) {
    if (!isTransformTimeout(error))
      throw error;
    console.warn("50-job request timed out. Retrying 25 + 25.");
    const firstBatch =
      await fetchBatch(
        searchExpression,
        25,
        after, previousClientsOnly
      );
    const firstEdges =
      firstBatch.edges || [];
    const firstCursor =
      firstBatch.pageInfo
        ?.endCursor;
    if (
      !firstBatch.pageInfo
        ?.hasNextPage ||
      !firstCursor
    ) {
      return firstBatch;
    }
    const secondBatch =
      await fetchBatch(
        searchExpression,
        25,
        firstCursor, previousClientsOnly
      );
    return {
      totalCount: Number(
        firstBatch.totalCount ||
        secondBatch.totalCount ||
        0
      ),
      edges: [
        ...firstEdges,
        ...(secondBatch.edges || [])
      ],
      pageInfo: {
        endCursor:
          secondBatch.pageInfo
            ?.endCursor ||
          firstCursor,
        hasNextPage:
          secondBatch.pageInfo
            ?.hasNextPage === true
      }
    };
  }
}

/* ========================= FETCH ALL RESULTS ========================= */

async function fetchAllJobs(searchExpression: string, previousClientsOnly = false) {
  const cacheKey =
    "preferred-location-v4-limit-5000:" + String(previousClientsOnly) + ":" + searchExpression.trim().toLowerCase();
  const cached = allJobsCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return {
      edges: cached.edges.slice(0, MAX_RESULTS),
      upstreamTotal:
        cached.upstreamTotal
    };
  }
  const allEdges: any[] = [];
  const seenJobIds = new Set<string>();
  const seenCursors = new Set<string>();
  let cursor = "0";
  let upstreamTotal = 0;
  let hasNextPage = true;
  while (hasNextPage && allEdges.length < MAX_RESULTS) {
    if (seenCursors.has(cursor)) {
      console.warn("Repeated cursor:", cursor);
      break;
    }
    seenCursors.add(cursor);
    const result =
      await fetch50Jobs(
        searchExpression,
        cursor, previousClientsOnly
      );
    upstreamTotal =
      Number(
        result.totalCount ||
        upstreamTotal ||
        0
      );
    for (const edge of result.edges || []) {
      if (allEdges.length >= MAX_RESULTS) break;
      const id = edge?.node?.id;
      if (
        !id ||
        seenJobIds.has(id)
      ) continue;
      seenJobIds.add(id);
      allEdges.push(edge);
    }
    if (allEdges.length >= MAX_RESULTS) break;
    hasNextPage =
      result.pageInfo
        ?.hasNextPage === true;
    const nextCursor =
      result.pageInfo
        ?.endCursor;
    if (
      !hasNextPage ||
      !nextCursor
    ) break;
    cursor = nextCursor;
  }
  allJobsCache.set(
    cacheKey,
    {
      expiresAt:
        Date.now() +
        CACHE_TTL,
      edges: allEdges,
      upstreamTotal
    }
  );
  if (allJobsCache.size > 20) {
    const oldest =
      allJobsCache
        .keys()
        .next()
        .value;
    if (oldest)
      allJobsCache.delete(oldest);
  }
  return {
    edges: allEdges,
    upstreamTotal
  };
}

/* ========================= FORMAT JOB ========================= */

async function formatJob(edge: any) {
  const job =
    edge?.node || {};
  const detailQualifications = await getPreferredQualifications(job.id);
  const searchLocation = joinLocationNames(
    Array.isArray(job.preferredFreelancerLocation)
      ? job.preferredFreelancerLocation
      : []
  );
  const preferredQualifications = detailQualifications || searchLocation
    ? {
        ...(detailQualifications ?? {}),
        location: searchLocation || detailQualifications?.location || null
      }
    : null;

  const activity =
    job?.job
      ?.activityStat
      ?.jobActivity || {};
  return {
    id:
      job.id || "",
    title:
      job.title || "",
    description:
      job.description || "",
    ciphertext:
      job.ciphertext || "",
    preferredQualifications,
    isPreviousClient: Boolean(job.freelancerClientRelation),
    freelancerClientRelation: job.freelancerClientRelation ?? null,
    applied:
      Boolean(job.applied),
    premium:
      Boolean(job.premium),
    publishedDateTime:
      job.publishedDateTime || null,
    totalApplicants:
      Number(
        job.totalApplicants || 0
      ),
    amount:job.amount || null,
    hourlyBudgetMin: job.hourlyBudgetMin ?? null,
    hourlyBudgetMax: job.hourlyBudgetMax ?? null,
    client: {
      totalFeedback:
        Number(
          job.client?.totalFeedback || 0
        ),
      totalReviews:
        Number(
          job.client?.totalReviews || 0
        ),
      totalHires:
        Number(
          job.client?.totalHires || 0
        ),
      totalPostedJobs:
        Number(
          job.client?.totalPostedJobs || 0
        ),
      verificationStatus:
        job.client?.verificationStatus || "",
      memberSinceDateTime:
        job.client?.memberSinceDateTime || null,
      memberSince: null,
      totalSpent:
        job.client?.totalSpent || null,
      location:
        job.client?.location || null
    },
    activity
  };
}

/* ========================= API ROUTE ========================= */

export async function GET(request: NextRequest) {
  try {
    const { searchParams } = new URL(request.url);
    if (searchParams.get("watchlistMode") === "true") return await watchlistPage(request);
    const searchExpression = (
      searchParams.get("q")?.trim() ||
      searchParams.get("skills")?.trim() ||
      ""
    );
    const requestedOffset =
      Number(
        searchParams.get("after") ||
        "0"
      );
    const offset =
      Number.isFinite(
        requestedOffset
      )
        ? Math.max(
          Math.trunc(
            requestedOffset
          ),
          0
        )
        : 0;
    const requestedFirst =
      Number(
        searchParams.get("first") ||
        PAGE_SIZE
      );
    const first =
      Number.isFinite(
        requestedFirst
      )
        ? Math.min(
          Math.max(
            Math.trunc(
              requestedFirst
            ),
            1
          ),
          PAGE_SIZE
        )
        : PAGE_SIZE;
    const countries =
      (
        searchParams.get(
          "countries"
        ) ||
        ""
      )
        .split(",")
        .map(x => x.trim())
        .filter(Boolean);
    const skills =
      (
        searchParams.get("skills") || ""
      )
        .split(",")
        .map(x => x.trim())
        .filter(Boolean);
    const optionalNumber = (value: string | null) => {
      if (!value?.trim())
        return undefined;
      const n = Number(value);
      return Number.isFinite(n)
        ? n
        : undefined;
    };
    const budgetMin =
      optionalNumber(
        searchParams.get(
          "budgetMin"
        )
      );
    const budgetMax =
      optionalNumber(
        searchParams.get(
          "budgetMax"
        )
      );
    const paymentParam =
      searchParams.get(
        "paymentVerified"
      );
    const paymentVerified:
      SearchOptions["paymentVerified"] =
      paymentParam === "verified" ||
        paymentParam === "unverified"
        ? paymentParam
        : "all";
    const applicants =
      searchParams.get(
        "applicants"
      ) ||
      "all";
    let applicantMin:
      number | undefined;
    let applicantMax:
      number | undefined;
    if (applicants !== "all") {
      const [min, max] =
        applicants
          .split("-")
          .map(Number);
      if (Number.isFinite(min))
        applicantMin = min;
      if (Number.isFinite(max))
        applicantMax = max;
    }
    const postedDaysRaw =
      optionalNumber(
        searchParams.get(
          "postedDays"
        )
      );
    const postedDays =
      postedDaysRaw &&
        postedDaysRaw > 0
        ? postedDaysRaw
        : undefined;
    const previousClient =
      searchParams.get(
        "previousClient"
      ) === "true";
    const previousClientsOnly = searchParams.get("previousClientsOnly") === "true";
    const options: SearchOptions = {
      countries,
      skills,
      budgetMin,
      budgetMax,
      paymentVerified,
      applicantMin,
      applicantMax,
      postedDays,
      previousClient
    };
    let nativePreviousFilter = previousClientsOnly;
    let source;
    try {
      source = await fetchAllJobs(searchExpression, nativePreviousFilter);
    } catch (error) {
      if (!previousClientsOnly || !/previousClients_eq/i.test(getErrorMessage(error)) || !/not defined|unknown|not supported|does not exist/i.test(getErrorMessage(error))) throw error;
      nativePreviousFilter = false;
      source = await fetchAllJobs(searchExpression);
    }
    const { edges: allEdges, upstreamTotal } = source;
    let filteredEdges =
      allEdges.filter(
        edge =>
          matchesAllFilters(
            edge,
            options
          )
      );
    if (previousClientsOnly) {
      filteredEdges = filteredEdges.filter(edge => Boolean(edge?.node?.freelancerClientRelation));
    }
    if (previousClient) {
      filteredEdges = [
        ...filteredEdges
      ].sort(
        (a, b) =>
          Number(
            Boolean(
              b?.node
                ?.freelancerClientRelation
            )
          ) -
          Number(
            Boolean(
              a?.node
                ?.freelancerClientRelation
            )
          )
      );
    }
    const total = filteredEdges.length;
    const jobs = await Promise.all(
      filteredEdges
        .slice(
          offset,
          offset + first
        )
        .map(formatJob)
    );
    const nextOffset = offset + first;
    const hasNextPage = nextOffset < total;
    return NextResponse.json({
      success: true,
      jobs,
      total,
      previousClientsOnly,
      nativePreviousFilter,
      sourceLimited: allEdges.length >= MAX_RESULTS || upstreamTotal > allEdges.length,
      sourceTotal:
        upstreamTotal,
      loadedSourceJobs:
        allEdges.length,
      pageSize: first,
      filters: options,
      pageInfo: {
        endCursor:
          hasNextPage
            ? String(nextOffset)
            : null,
        hasNextPage
      }
    });
  } catch (error: any) {
    console.error("UPWORK JOB SEARCH ERROR:", error);
    if (
      isUpworkReauthError(
        error
      )
    ) {
      return NextResponse.json(
        {
          success: false,
          jobs: [],
          total: 0,
          totalCount: 0,
          error:
            "UPWORK_REAUTH_REQUIRED",
          reauthRequired:
            true,
          message:
            "Upwork authorization is required.",
          reauthReason:
            error?.reason ||
            "The Upwork refresh token is no longer valid.",
          reauthUrl:
            "/api/upwork/connect"
        },
        {
          status: 401
        }
      );
    }
    return NextResponse.json(
      {
        success: false,
        jobs: [],
        total: 0,
        error:
          error?.message ||
          "Unable to search Upwork jobs"
      },
      {
        status: error?.status === 429 ? 429 : 500,
        ...(error?.status === 429 && error?.retryAfter ? { headers: { "Retry-After": String(error.retryAfter) } } : {})
      }
    );
  }
}
