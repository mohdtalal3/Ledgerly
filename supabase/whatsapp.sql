-- Apply once after schema.sql. Each WhatsApp message has a stable transaction UUID.
create or replace function public.whatsapp_record(
  message_uuid uuid, account_uuid uuid, label_uuid uuid, kind text,
  amount numeric, currency_name text, entry_date date, memo text, taxable boolean
) returns text language plpgsql security invoker set search_path = public as $$
declare
  owner_id constant uuid := '00000000-0000-0000-0000-000000000001';
  settings app_settings%rowtype;
  acct accounts%rowtype;
  pkr numeric(20,4);
  usd numeric(20,4);
  tax numeric;
begin
  select * into strict settings from app_settings where profile_id=owner_id for update;
  if exists(select from transactions where id=message_uuid) then return 'duplicate'; end if;
  select * into strict acct from accounts where id=account_uuid and profile_id=owner_id and not is_archived for update;
  if kind='expense' then
    perform 1 from expense_categories where id=label_uuid and profile_id=owner_id and not is_archived;
  elsif kind='income' then
    perform 1 from income_sources where id=label_uuid and profile_id=owner_id and not is_archived;
  else raise exception 'Unknown kind';
  end if;
  if not found then raise exception 'Unknown label'; end if;
  pkr := case when currency_name='PKR' then amount else amount*settings.usd_to_pkr_rate end;
  usd := case when currency_name='USD' then amount else amount/settings.usd_to_pkr_rate end;
  if kind='expense' and not settings.allow_negative_balances and
    (select current_balance from account_balances where id=account_uuid) <
    (case when acct.default_currency='PKR' then pkr else usd end)
  then return 'insufficient'; end if;
  insert into transactions(id,profile_id,account_id,type,transaction_date,original_amount,original_currency,
    exchange_rate,amount_pkr,amount_usd,description,expense_category_id,income_source_id)
  values(message_uuid,owner_id,account_uuid,kind::transaction_kind,entry_date,amount,currency_name::currency_code,
    settings.usd_to_pkr_rate,pkr,usd,memo,case when kind='expense' then label_uuid end,case when kind='income' then label_uuid end);
  if kind='income' then
    tax := case when taxable then settings.tax_percentage else 0 end;
    insert into tax_liabilities(profile_id,income_transaction_id,tax_percentage,amount_pkr,amount_usd,status)
    values(owner_id,message_uuid,tax,round(pkr*tax/100,4),round(usd*tax/100,4),
      case when round(pkr*tax/100,4)=0 then 'paid'::tax_status else 'unpaid'::tax_status end);
  end if;
  return 'saved';
end $$;
revoke execute on function public.whatsapp_record from public, anon, authenticated;
grant execute on function public.whatsapp_record to service_role;
