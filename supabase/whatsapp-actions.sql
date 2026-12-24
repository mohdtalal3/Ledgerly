-- Run after whatsapp.sql. These actions only record movements in Ledgerly.
create or replace function public.whatsapp_action(
 p_id uuid, p_kind text, p_account uuid, p_target uuid, p_person text,
 p_amount numeric, p_currency public.currency_code, p_date date, p_rate numeric
) returns text language plpgsql security invoker set search_path=public as $$
declare
 owner_id constant uuid := '00000000-0000-0000-0000-000000000001';
 cfg app_settings%rowtype;
 acct accounts%rowtype;
 fx numeric;
 pk numeric(20,4);
 us numeric(20,4);
 contact uuid;
 movement uuid;
 part numeric;
 remaining numeric;
 due record;
begin
 select * into strict cfg from app_settings where profile_id=owner_id for update;
 if exists(select from transactions where id=p_id) then return 'Already recorded.'; end if;
 if p_amount is null or p_amount<=0 or p_amount>1e12 or p_amount<>round(p_amount,4)
    or p_kind is null or p_kind not in ('transfer','lend','repayment','tax_payment')
    or p_date > (now() at time zone 'Asia/Karachi')::date then return 'Invalid entry.'; end if;
 select * into acct from accounts where profile_id=owner_id and id=p_account and not is_archived for update;
 if not found then return 'Account unavailable.'; end if;
 fx := cfg.usd_to_pkr_rate;
 pk := case when p_currency='PKR' then p_amount else p_amount*fx end;
 us := case when p_currency='USD' then p_amount else p_amount/fx end;
 if least(pk,us)<=0 then return 'Amount too small.'; end if;
 if p_kind<>'repayment' and not cfg.allow_negative_balances and
    (select current_balance from account_balances where id=p_account) <
    (case when acct.default_currency='PKR' then pk else us end)
 then return 'Insufficient balance.'; end if;

 if p_kind='transfer' then
   if p_target=p_account or not exists(select from accounts where profile_id=owner_id and id=p_target and not is_archived)
   then return 'Choose two different active accounts.'; end if;
   insert into transfers(profile_id,from_account_id,to_account_id,transfer_date,original_amount,original_currency,exchange_rate)
   values(owner_id,p_account,p_target,p_date,p_amount,p_currency,fx) returning id into movement;
   insert into transactions(id,profile_id,account_id,type,transaction_date,original_amount,original_currency,exchange_rate,amount_pkr,amount_usd,description,transfer_id)
   values(p_id,owner_id,p_account,'transfer_out',p_date,p_amount,p_currency,fx,pk,us,'Account transfer',movement),
         (gen_random_uuid(),owner_id,p_target,'transfer_in',p_date,p_amount,p_currency,fx,pk,us,'Account transfer received',movement);
 elsif p_kind in ('lend','repayment') then
   if coalesce(length(trim(p_person)),0) not between 1 and 120 then return 'Specify a person.'; end if;
   select id into contact from loan_contacts where profile_id=owner_id and name_key=lower(trim(p_person)) and not is_archived for update;
   if p_kind='repayment' then
     if contact is null or pk>(select outstanding_pkr from loan_contact_balances where id=contact)
     then return 'Repayment exceeds outstanding loan. Check loans.'; end if;
   elsif contact is null then
     insert into loan_contacts(profile_id,name) values(owner_id,trim(p_person))
       on conflict(profile_id,name_key) do nothing returning id into contact;
     if contact is null then return 'Check archived loan contacts.'; end if;
   end if;
   insert into transactions(id,profile_id,account_id,type,transaction_date,original_amount,original_currency,exchange_rate,amount_pkr,amount_usd,description)
   values(p_id,owner_id,p_account,case when p_kind='lend' then 'loan_out'::transaction_kind else 'loan_repayment'::transaction_kind end,
     p_date,p_amount,p_currency,fx,pk,us,(case when p_kind='lend' then 'Loan to ' else 'Loan repayment from ' end)||trim(p_person));
   insert into loan_entries(profile_id,contact_id,transaction_id,entry_type,entry_date,original_amount,original_currency,exchange_rate,amount_pkr,amount_usd)
   values(owner_id,contact,p_id,p_kind::loan_entry_kind,p_date,p_amount,p_currency,fx,pk,us);
 else
   if p_currency<>'PKR' or p_rate is null then return 'Specify PKR and tax rate.'; end if;
   perform 1 from tax_liabilities where profile_id=owner_id and tax_percentage=p_rate for update;
   if pk>(select coalesce(sum(greatest(amount_pkr-paid_pkr,0)),0) from tax_liability_balances where profile_id=owner_id and tax_percentage=p_rate)
   then return 'Payment exceeds tax due at this rate. Check tax.'; end if;
   remaining := pk;
   for due in select id,amount_pkr-paid_pkr as unpaid from tax_liability_balances
      where profile_id=owner_id and tax_percentage=p_rate and amount_pkr>paid_pkr order by created_at,id
   loop
     exit when remaining=0;
     part := least(remaining,due.unpaid);
     if round(part/fx,4)=0 then raise exception 'Tax portion too small'; end if;
     movement := case when remaining=pk then p_id else gen_random_uuid() end;
     insert into transactions(id,profile_id,account_id,type,transaction_date,original_amount,original_currency,exchange_rate,amount_pkr,amount_usd,description)
     values(movement,owner_id,p_account,'tax_payment',p_date,part,'PKR',fx,part,part/fx,'Tax payment');
     insert into tax_payments(profile_id,liability_id,transaction_id,amount_pkr,amount_usd,paid_at)
     values(owner_id,due.id,movement,part,part/fx,p_date);
     update tax_liabilities set status=case when part=due.unpaid then 'paid'::tax_status else 'partial'::tax_status end where id=due.id;
     remaining := remaining-part;
   end loop;
   if remaining<>0 then raise exception 'Tax allocation failed'; end if;
 end if;
 return 'saved';
end $$;
revoke execute on function public.whatsapp_action from public,anon,authenticated;
grant execute on function public.whatsapp_action to service_role;

create or replace function public.whatsapp_summary(p_start date,p_end date,p_account uuid)
returns table(kind text,label text,total numeric) language sql stable security invoker set search_path=public as $$
 select t.type::text,coalesce(c.name,s.name,'Other'),sum(t.amount_pkr)
 from transactions t left join expense_categories c on c.id=t.expense_category_id
 left join income_sources s on s.id=t.income_source_id
 where t.profile_id='00000000-0000-0000-0000-000000000001' and t.deleted_at is null
 and t.transaction_date between p_start and p_end and (p_account is null or t.account_id=p_account)
 and t.type in ('income','expense') group by 1,2 order by 3 desc
$$;
revoke execute on function public.whatsapp_summary from public,anon,authenticated;
grant execute on function public.whatsapp_summary to service_role;
