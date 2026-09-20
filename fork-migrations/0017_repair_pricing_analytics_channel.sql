UPDATE pricing_analytics_points
SET channel_id = (
  SELECT c.id
  FROM whatsapp_channels c
  JOIN whatsapp_accounts a ON a.id = c.account_id
  WHERE a.waba_id = pricing_analytics_points.waba_id
    AND (
      c.phone_number_id = pricing_analytics_points.phone_number_id
      OR replace(replace(replace(replace(replace(c.display_phone_number,
        '+',''),' ',''),'-',''),'(',''),')','') =
        replace(replace(replace(replace(replace(pricing_analytics_points.phone_number_id,
          '+',''),' ',''),'-',''),'(',''),')','')
    )
  LIMIT 1
)
WHERE channel_id IS NULL
  AND phone_number_id IS NOT NULL
  AND EXISTS (
    SELECT 1
    FROM whatsapp_channels c
    JOIN whatsapp_accounts a ON a.id = c.account_id
    WHERE a.waba_id = pricing_analytics_points.waba_id
      AND (
        c.phone_number_id = pricing_analytics_points.phone_number_id
        OR replace(replace(replace(replace(replace(c.display_phone_number,
          '+',''),' ',''),'-',''),'(',''),')','') =
          replace(replace(replace(replace(replace(pricing_analytics_points.phone_number_id,
            '+',''),' ',''),'-',''),'(',''),')','')
      )
  );
