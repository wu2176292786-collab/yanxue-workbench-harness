/**
 * $1 是会话用户，$2 是本次请求统一的当前时间。先限定用户权益，再做过滤、排序和计数。
 * 仅授权且同版的详情可以覆盖列表字段。日期精度用当日结束作为内部排序界限，不下发虚构时刻。
 */
export const opportunities = `
WITH mine AS (
  SELECT notice_id, max(created_at) AS matched_at, min(created_at) AS first_matched_at,
         array_agg(DISTINCT rule_id) AS rule_ids,
         (array_agg(reason ORDER BY created_at DESC,id DESC))[1] AS reason
    FROM radar_matches WHERE owner_id=$1 GROUP BY notice_id
  UNION ALL
  SELECT f.notice_id, f.updated_at, NULL::timestamptz, '{}'::text[], '{}'::jsonb
    FROM radar_followups f
   WHERE f.owner_id=$1 AND (f.starred OR f.followup_status <> 'none' OR f.adopted_at IS NOT NULL OR f.hidden_at IS NOT NULL)
     AND NOT EXISTS (SELECT 1 FROM radar_matches m WHERE m.owner_id=$1 AND m.notice_id=f.notice_id)
), visible AS (
  SELECT mine.*, n.source_notice_id,n.provider,n.title,n.buyer,n.region_name,n.notice_type,n.published_at,n.version,n.summary,
         COALESCE(f.starred,false) AS starred, COALESCE(f.followup_status,'none') AS followup_status,
         f.adopted_at,f.hidden_at,f.note,
         f.adopted_at IS NOT NULL AND d.notice_id IS NULL AS detail_stale,
         COALESCE(d.detail->>'projectNo', n.project_no) AS project_no,
         COALESCE((d.detail->>'budgetCny')::numeric, n.budget_cny) AS budget_cny,
         COALESCE(d.detail->>'sourceUrl',n.source_url) AS source_url,
         d.detail->'parseWarnings' AS parse_warnings,
         (d.detail->>'signupDeadlineAt')::timestamptz AS signup_at,
         d.detail->>'signupDeadlineDate' AS signup_date,
         CASE WHEN d.detail->>'bidDeadlineDate' IS NULL THEN COALESCE((d.detail->>'bidDeadlineAt')::timestamptz,n.deadline_at) END AS deadline_at,
         COALESCE(to_char((d.detail->>'bidDeadlineAt')::timestamptz AT TIME ZONE 'Asia/Shanghai','YYYY-MM-DD'),
                  d.detail->>'bidDeadlineDate',n.deadline_date) AS deadline_date
    FROM mine JOIN radar_notices n USING (notice_id)
    LEFT JOIN radar_followups f ON f.owner_id=$1 AND f.notice_id=n.notice_id
    LEFT JOIN radar_notice_details d ON f.adopted_at IS NOT NULL AND d.notice_id=n.notice_id AND d.notice_version=n.version
), deadlines AS (
  SELECT visible.*,
    COALESCE(signup_at, (signup_date::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai' - interval '1 microsecond') AS signup_end,
    COALESCE(deadline_at, (deadline_date::date+1)::timestamp AT TIME ZONE 'Asia/Shanghai' - interval '1 microsecond') AS bid_end
  FROM visible
), opportunities AS (
  SELECT deadlines.*,
    CASE WHEN notice_type IS DISTINCT FROM '终止公告' THEN
      LEAST(CASE WHEN signup_end>$2::timestamptz THEN signup_end END, CASE WHEN bid_end>$2::timestamptz THEN bid_end END)
    END AS next_end
  FROM deadlines
)`;

export const closingSoon = `n.next_end < (date_trunc('day',$2::timestamptz AT TIME ZONE 'Asia/Shanghai')
  + interval '4 days') AT TIME ZONE 'Asia/Shanghai'`;
export const todayOnly = `(n.first_matched_at AT TIME ZONE 'Asia/Shanghai')::date =
  ($2::timestamptz AT TIME ZONE 'Asia/Shanghai')::date`;
