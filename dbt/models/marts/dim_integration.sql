select
    integration_slug,
    display_name,
    category as integration_category,
    auth_type
from {{ ref('integrations') }}
