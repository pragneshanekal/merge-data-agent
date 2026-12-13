-- Maps every spelling of an integration we have seen to its canonical slug.
-- Spellings are compared on letters only, so 'QuickBooksOnline', ' QUICKBOOKS_ONLINE '
-- and 'quickbooks_online' all match. Legacy aliases come from a seed.
select
    regexp_replace(lower(integration_slug), '[^a-z]', '', 'g') as match_key,
    integration_slug
from {{ ref('integrations') }}
union all
select
    regexp_replace(lower(alias), '[^a-z]', '', 'g') as match_key,
    integration_slug
from {{ ref('integration_aliases') }}
