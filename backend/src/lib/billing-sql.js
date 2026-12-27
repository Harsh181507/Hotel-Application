// A stay's bill added up in SQL, for lists of many stays (one bill: getBill in billing.js).
// Use after "FROM stays s"; gives t.items, t.discount, t.gst, t.total and t.paid in paise.
export const BILL_TOTALS = `
  CROSS JOIN LATERAL (
    SELECT c.items, c.discount, c.gst, c.items + c.discount + c.gst AS total, p.paid
      FROM (SELECT COALESCE(sum(amount_paise) FILTER (WHERE kind <> 'discount'), 0)::int AS items,
                   COALESCE(sum(amount_paise) FILTER (WHERE kind = 'discount'), 0)::int AS discount,
                   COALESCE(sum(tax_paise), 0)::int AS gst
              FROM charges WHERE stay_id = s.id AND voided_at IS NULL) c,
           (SELECT COALESCE(sum(amount_paise), 0)::int AS paid FROM payments WHERE stay_id = s.id AND status = 'confirmed') p
  ) t`;
