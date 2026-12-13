// Ad management for standard projects: client-safe types only; the store lives in ad-manager.ts.
// Plans are approved by a person, created on Meta as PAUSED, and only start after a second, explicit go-ahead.
export const AD_LIMITS={plans:50,maxDays:31,countries:10,minRadiusKm:1,maxRadiusKm:80,minAge:18,maxAge:65} as const;
// Local targeting of a Meta or Google Search plan: a circle around a point (a shop, a clinic) and, on Meta, an age range.
// Without it a plan reaches its whole countries, as before.
export type AdTargeting={near:{lat:number;lng:number;km:number}|null;ageMin:number|null;ageMax:number|null};
export const AD_OBJECTIVES=['OUTCOME_AWARENESS','OUTCOME_TRAFFIC','OUTCOME_APP_PROMOTION'] as const;
export const AD_SPECIAL_CATEGORIES=['NONE','EMPLOYMENT','HOUSING','CREDIT','ISSUES_ELECTIONS_POLITICS'] as const;
export type AdPlanState='draft'|'approved'|'creating'|'created'|'starting'|'active'|'paused'|'failed';
export type AdAccountView={connectionId:string;adAccountId:string;name:string;currency:string;status:number|null;timezone:string|null;checkedAt:string};
export type AdPolicyView={currency:string;dailyCapMinor:number;monthlyCapMinor:number;revision:number;updatedAt:string};
export type AdPlanView={
  id:string;name:string;objective:typeof AD_OBJECTIVES[number];specialCategory:typeof AD_SPECIAL_CATEGORIES[number];dailyBudgetMinor:number;currency:string;
  startDate:string;endDate:string;days:number;totalMinor:number;countries:string[];targeting:AdTargeting|null;linkUrl:string;state:AdPlanState;
  app:{store:'apple'|'google';appId:string;storeUrl:string;metaApplicationId?:string;targetCostMinor?:number}|null;
  approved:boolean;approvedAt:string|null;providerCampaignId:string|null;lastError:string|null;spendMinor:number|null;impressions:number|null;clicks:number|null;spendCheckedAt:string|null;revision:number;updatedAt:string;
  // Click-to-WhatsApp plans (Meta): the Facebook Page linked to the WhatsApp number.
  whatsapp:{pageId:string}|null;
  // Lead ads (Meta instant form): the Page, the privacy notice, the questions; formId once the form exists on Meta.
  leadForm:{pageId:string;privacyUrl:string;questions:string[];formId:string|null;syncedAt:string|null}|null;
};
// The last 14 days a provider reported for one sent ad; fatigue compares the last 3 delivery days with the days before.
export type AdCreativeStats={from:string;to:string;impressions:number;clicks:number;spendMinor:number;currency:string;conversions:number|null;ctr:number|null;cpaMinor:number|null;fatigue:{recentCtr:number;earlierCtr:number}|null;days:{day:string;impressions:number;clicks:number;spendMinor:number}[]};
// An ad image of a created Meta or TikTok plan (ad-creatives.ts); the thumbnail is a small JPEG data URL.
export type AdCreativeView={id:string;planId:string;thumbnail:string;width:number;height:number;headline:string;primaryText:string;cta:string;pageId:string;videoUrl:string|null;videoBytes:number|null;videoRef:string|null;state:'draft'|'approved'|'uploading'|'uploaded'|'failed';approved:boolean;revision:number;imageRef:string|null;adRef:string|null;lastError:string|null;uploadedAt:string|null;updatedAt:string;stats:AdCreativeStats|null;best:boolean;statsCheckedAt:string|null};
// The TikTok ad group and identity Ryzevo sets up once per plan, so video ads can be made in it.
export type TikTokAdSetupView={ready:boolean;adgroupId:string|null;displayName:string|null;needsAppId:boolean;createdAt:string|null};
// bookings: appointments made on the project's own booking page since then, counted without any manual entry.
// leads: forms filled in Meta lead ads since then (fetched from Meta, kept encrypted), also counted by themselves.
export type AdResults={currency:string;minorUnit:number;spendMinor:number;since:string;bookings:{count:number;costMinor:number|null}|null;leads:{count:number;costMinor:number|null}|null;goals:{id:string;label:{tr:string;en:string};stages:{label:{tr:string;en:string};value:number;observedAt:string;costMinor:number|null}[]}[]};
export type AdsSnapshot={
  account:AdAccountView|null;policy:AdPolicyView|null;plans:AdPlanView[];minorUnit:number;
  plannedActiveMinor:number;launchEnabled:boolean;canWrite:boolean;canManage:boolean;canApprove:boolean;
  provider:'meta'|'google'|'linkedin'|'tiktok'|'apple_search';pendingVerification:boolean;providerReady:boolean;
  // The project's mobile apps (Mobile growth), offered as the promoted app of an app-install plan.
  apps:{id:string;name:string;appleId:string;packageName:string}[];
  // Cost per result: the spend read from every ad account (one currency) against the latest goal figures the team recorded
  // since the first plan with spend began. Plain division; no attribution or return is claimed.
  results:AdResults|null;
  // Spend warnings of this provider's running plans and the project's thresholds (ad-alerts.ts).
  alerts?:{warnings:{kind:'overspend'|'cpi';planId:string;day:string;spendMinor:number;limitMinor:number;installs?:number;cpiMinor?:number|null;currency:string}[];settings:{overspendPercent:number;cpiCaps:Record<string,number>;updatedAt:string|null};canEdit:boolean;
    // Opt-in automatic pause (ad-auto-pause.ts) and its last attempts.
    autoPause?:{enabled:boolean;kinds:('overspend'|'cpi')[];enabledAt:string|null;enabledByMe:boolean;recent:{planId:string;kind:'overspend'|'cpi';outcome:'paused'|'failed';spendMinor:number;limitMinor:number;currency:string;at:string}[]}};
};
