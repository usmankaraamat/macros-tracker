-- Ensure service_role can execute product activity and event RPCs explicitly.
grant execute on function record_product_activity(text, uuid, uuid, boolean, boolean, boolean) to service_role;
grant execute on function record_product_event(text, uuid, text, text) to service_role;
