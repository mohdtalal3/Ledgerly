"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { DEFAULT_PROFILE_ID } from "@/lib/constants";
import { requireSession } from "@/lib/auth/session";
import { calculateLoanOutstanding, calculateTax, calculateTransferFee, calculateTransferNetAmount, decimal, convertMoney } from "@/lib/finance";
import { getSupabaseAdmin } from "@/lib/supabase/server";
import { accountSchema, combinedTaxPaymentSchema, loanEntrySchema, settingsSchema, taxPaymentSchema, transactionSchema, transferSchema } from "@/lib/validations";

export type ActionState = { ok?: boolean; updated?: boolean; error?: string };
const text = (form: FormData, name: string) => String(form.get(name) ?? "");

export async function saveTransaction(_: ActionState, form: FormData): Promise<ActionState> {
  await requireSession();
  const parsed = transactionSchema.safeParse({
    id: text(form,"id") || undefined, type:text(form,"type"), amount:text(form,"amount"), currency:text(form,"currency"), accountId:text(form,"accountId"),
    date:text(form,"date"), description:text(form,"description"), notes:text(form,"notes"), exchangeRate:text(form,"exchangeRate"),
    categoryId:text(form,"categoryId") || undefined, sourceId:text(form,"sourceId") || undefined, merchant:text(form,"merchant"),
    reference:text(form,"reference"), taxable:form.get("taxable") === "on",
  });
  if (!parsed.success) return { error: parsed.error.issues[0]?.message ?? "Check the form" };
  const value = parsed.data; const converted = convertMoney(value.amount, value.currency, value.exchangeRate); const db = getSupabaseAdmin();
  if(value.id){const{data:existing,error}=await db.from("transactions").select("type").eq("id",value.id).eq("profile_id",DEFAULT_PROFILE_ID).is("deleted_at",null).single();if(error||!existing)return{error:"Transaction not found"};if(existing.type!==value.type||!["income","expense"].includes(existing.type))return{error:"Transaction type cannot be changed while editing"};}
  const row = { profile_id:DEFAULT_PROFILE_ID, account_id:value.accountId, type:value.type, transaction_date:value.date, original_amount:value.amount,
    original_currency:value.currency, exchange_rate:value.exchangeRate, amount_pkr:converted.amountPkr, amount_usd:converted.amountUsd,
    description:value.description || (value.type === "income" ? "Income" : "Expense"), notes:value.notes || null, merchant:value.merchant || null, reference:value.reference || null,
    expense_category_id:value.categoryId ?? null, income_source_id:value.sourceId ?? null };
  const result = value.id ? await db.from("transactions").update(row).eq("id",value.id).eq("profile_id",DEFAULT_PROFILE_ID).select("id").single()
    : await db.from("transactions").insert(row).select("id").single();
  if (result.error) return { error: result.error.message };
  if (value.type === "income") {
    const { data: setting } = await db.from("app_settings").select("tax_percentage").eq("profile_id",DEFAULT_PROFILE_ID).single();
    const taxRate = value.taxable ? Number(setting?.tax_percentage ?? 5) : 0;
    const amountPkr=calculateTax(converted.amountPkr,taxRate),amountUsd=calculateTax(converted.amountUsd,taxRate);
    const{data:existingLiability}=await db.from("tax_liabilities").select("tax_payments(amount_pkr)").eq("income_transaction_id",result.data.id).maybeSingle();
    const payments=existingLiability?.tax_payments as unknown as Array<{amount_pkr:string}>|null;const paid=(payments??[]).reduce((total,payment)=>total+Number(payment.amount_pkr),0);const due=Number(amountPkr);const status=due<=0||paid>=due-0.0001?"paid":paid>0?"partial":"unpaid";
    const liability = { profile_id:DEFAULT_PROFILE_ID, income_transaction_id:result.data.id, tax_percentage:taxRate,
      amount_pkr:amountPkr, amount_usd:amountUsd, status };
    const { error } = await db.from("tax_liabilities").upsert(liability,{ onConflict:"income_transaction_id" });
    if (error) return { error:`Transaction saved, but tax sync failed: ${error.message}` };
  }
  revalidatePath("/", "layout"); return { ok:true };
}

export async function deleteTransaction(id: string) {
  await requireSession();
  const db=getSupabaseAdmin();const deletedAt=new Date().toISOString();
  const{data:transaction}=await db.from("transactions").select("type,transfer_id").eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID).single();
  if(transaction?.transfer_id){
    await db.from("transactions").update({deleted_at:deletedAt}).eq("transfer_id",transaction.transfer_id).eq("profile_id",DEFAULT_PROFILE_ID);
    await db.from("transfers").update({deleted_at:deletedAt}).eq("id",transaction.transfer_id).eq("profile_id",DEFAULT_PROFILE_ID);
  }else if(transaction?.type==="income"){
    const{data:liability}=await db.from("tax_liabilities").select("id,tax_payments(transaction_id)").eq("income_transaction_id",id).maybeSingle();
    const paymentIds=(liability?.tax_payments as {transaction_id:string}[]|undefined)?.map(p=>p.transaction_id)??[];
    if(paymentIds.length)await db.from("transactions").update({deleted_at:deletedAt}).in("id",paymentIds);
    if(liability)await db.from("tax_liabilities").delete().eq("id",liability.id);
    await db.from("transactions").update({deleted_at:deletedAt}).eq("id",id);
  }else if(transaction?.type==="tax_payment"){
    const{data:payment}=await db.from("tax_payments").select("liability_id").eq("transaction_id",id).maybeSingle();
    if(payment){await db.from("tax_payments").delete().eq("transaction_id",id);const{data:liability}=await db.from("tax_liabilities").select("amount_pkr,tax_payments(amount_pkr)").eq("id",payment.liability_id).single();const paid=(liability?.tax_payments as{amount_pkr:string}[]|undefined)?.reduce((n,p)=>n+Number(p.amount_pkr),0)??0;const status=paid<=0?"unpaid":paid>=Number(liability?.amount_pkr??0)-0.0001?"paid":"partial";await db.from("tax_liabilities").update({status}).eq("id",payment.liability_id)}
    await db.from("transactions").update({deleted_at:deletedAt}).eq("id",id);
  }else if(transaction?.type==="loan_out"||transaction?.type==="loan_repayment"){
    await db.from("loan_entries").delete().eq("transaction_id",id).eq("profile_id",DEFAULT_PROFILE_ID);
    await db.from("transactions").update({deleted_at:deletedAt}).eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID);
  }else await db.from("transactions").update({ deleted_at:deletedAt }).eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID);
  revalidatePath("/", "layout");
}

export async function saveTransfer(_: ActionState, form: FormData): Promise<ActionState> {
  await requireSession();
  const parsed = transferSchema.safeParse({ fromAccountId:text(form,"fromAccountId"),toAccountId:text(form,"toAccountId"),amount:text(form,"amount"),currency:text(form,"currency"),date:text(form,"date"),exchangeRate:text(form,"exchangeRate"),feeMode:text(form,"feeMode"),fee:text(form,"fee"),notes:text(form,"notes") });
  if (!parsed.success) return { error:parsed.error.issues[0]?.message ?? "Check the transfer" };
  const v=parsed.data, db=getSupabaseAdmin(), converted=convertMoney(v.amount,v.currency,v.exchangeRate);
  const [{ data: balance },{ data: settings }] = await Promise.all([db.from("account_balances").select("current_balance,default_currency").eq("id",v.fromAccountId).single(),db.from("app_settings").select("allow_negative_balances").eq("profile_id",DEFAULT_PROFILE_ID).single()]);
  const feeAmount=calculateTransferFee(v.amount,v.fee,v.feeMode);
  const feeConverted=Number(feeAmount)>0?convertMoney(feeAmount,v.currency,v.exchangeRate):{amountPkr:"0",amountUsd:"0"};
  const netAmount=calculateTransferNetAmount(v.amount,feeAmount);
  const netConverted=convertMoney(netAmount,v.currency,v.exchangeRate);
  const debit = balance?.default_currency === "USD" ? Number(converted.amountUsd) : Number(converted.amountPkr);
  if (!settings?.allow_negative_balances && Number(balance?.current_balance ?? 0) < debit) return { error:"The source account does not have enough money" };
  const { data: transfer,error }=await db.from("transfers").insert({profile_id:DEFAULT_PROFILE_ID,from_account_id:v.fromAccountId,to_account_id:v.toAccountId,transfer_date:v.date,original_amount:v.amount,original_currency:v.currency,exchange_rate:v.exchangeRate,fee_amount:feeAmount,notes:v.notes||null}).select("id").single();
  if(error) return {error:error.message};
  const common={profile_id:DEFAULT_PROFILE_ID,transaction_date:v.date,original_currency:v.currency,exchange_rate:v.exchangeRate,transfer_id:transfer.id,notes:v.notes||null};
  type TransferTransactionRow=typeof common&{original_amount:number|string;amount_pkr:string;amount_usd:string;account_id:string;type:string;description:string;expense_category_id?:string};
  const transferRow={...common,original_amount:netAmount,amount_pkr:netConverted.amountPkr,amount_usd:netConverted.amountUsd};
  const rows:TransferTransactionRow[]=[{...transferRow,account_id:v.fromAccountId,type:"transfer_out",description:`Account transfer (${v.amount} ${v.currency} total)`},{...transferRow,account_id:v.toAccountId,type:"transfer_in",description:"Account transfer received"}];
  if(Number(feeAmount)>0){const{data:other}=await db.from("expense_categories").select("id").eq("profile_id",DEFAULT_PROFILE_ID).eq("name","Other").single();rows.push({...common,account_id:v.fromAccountId,type:"expense",description:`Transfer fee (${v.feeMode === "percent" ? `${v.fee}%` : "fixed"})`,original_amount:feeAmount,amount_pkr:feeConverted.amountPkr,amount_usd:feeConverted.amountUsd,expense_category_id:other?.id});}
  const {error:txError}=await db.from("transactions").insert(rows);
  if(txError){await db.from("transfers").delete().eq("id",transfer.id);return {error:txError.message};}
  revalidatePath("/","layout"); return {ok:true};
}

export async function payTax(_:ActionState, form:FormData):Promise<ActionState>{
  await requireSession(); const parsed=taxPaymentSchema.safeParse({liabilityId:text(form,"liabilityId"),accountId:text(form,"accountId"),amount:text(form,"amount"),date:text(form,"date"),notes:text(form,"notes")});
  if(!parsed.success)return{error:parsed.error.issues[0]?.message??"Check the payment"};
  const db=getSupabaseAdmin(); const {data:settings}=await db.from("app_settings").select("usd_to_pkr_rate").eq("profile_id",DEFAULT_PROFILE_ID).single();
  if(!settings?.usd_to_pkr_rate)return{error:"No exchange rate is available"};
  const {error}=await db.rpc("record_tax_payment",{p_profile_id:DEFAULT_PROFILE_ID,p_liability_id:parsed.data.liabilityId,p_account_id:parsed.data.accountId,p_amount:parsed.data.amount,p_currency:"PKR",p_rate:settings.usd_to_pkr_rate,p_date:parsed.data.date,p_notes:parsed.data.notes??null});
  if(error)return{error:error.message}; revalidatePath("/","layout"); return{ok:true};
}

export async function payCombinedTax(_:ActionState,form:FormData):Promise<ActionState>{
  await requireSession();const parsed=combinedTaxPaymentSchema.safeParse({taxPercentage:text(form,"taxPercentage"),accountId:text(form,"accountId"),amount:text(form,"amount"),date:text(form,"date"),notes:text(form,"notes")});if(!parsed.success)return{error:parsed.error.issues[0]?.message??"Check the payment"};
  const v=parsed.data,db=getSupabaseAdmin();const[{data:settings},{data:balance},{data:rows,error:rowsError}]=await Promise.all([db.from("app_settings").select("usd_to_pkr_rate,allow_negative_balances").eq("profile_id",DEFAULT_PROFILE_ID).single(),db.from("account_balances").select("current_balance,default_currency").eq("id",v.accountId).eq("profile_id",DEFAULT_PROFILE_ID).single(),db.from("tax_liability_balances").select("id,amount_pkr,paid_pkr,income_date").eq("profile_id",DEFAULT_PROFILE_ID).eq("tax_percentage",v.taxPercentage).order("income_date")]);
  if(rowsError)return{error:rowsError.message};if(!settings?.usd_to_pkr_rate)return{error:"No exchange rate is available"};
  const minimum=decimal(settings.usd_to_pkr_rate).mul("0.00005").plus("0.0001");
  const open=(rows??[]).map(row=>({id:row.id,due:decimal(row.amount_pkr).minus(decimal(row.paid_pkr))})).filter(row=>row.due.gte(minimum));
  const total=open.reduce((sum,row)=>sum.plus(row.due),decimal(0));let remaining=decimal(v.amount);if(!open.length)return{error:"There is no payable tax remaining"};if(remaining.gt(total.plus("0.01")))return{error:"Payment exceeds outstanding tax"};if(remaining.gt(total))remaining=total;if(remaining.lt(minimum))return{error:`Minimum tax payment is PKR ${minimum.toFixed(2)}`};
  const paymentAmount=remaining;const allocations:Array<{id:string;amount:ReturnType<typeof decimal>}>=[];for(const liability of open){if(remaining.lte(0))break;const portion=DecimalMin(remaining,liability.due);allocations.push({id:liability.id,amount:portion});remaining=remaining.minus(portion)}
  const last=allocations.at(-1);if(last&&last.amount.lt(minimum)){const needed=minimum.minus(last.amount);let shifted=false;for(let index=allocations.length-2;index>=0;index--){const available=allocations[index].amount.minus(minimum);if(available.gte(needed)){allocations[index].amount=allocations[index].amount.minus(needed);last.amount=last.amount.plus(needed);shifted=true;break}}if(!shifted)return{error:`This amount creates an unpayable rounding remainder. Pay at least PKR ${minimum.toFixed(2)} more or less.`};}
  const converted=convertMoney(paymentAmount,"PKR",settings.usd_to_pkr_rate);const debit=balance?.default_currency==="USD"?Number(converted.amountUsd):Number(converted.amountPkr);if(!settings.allow_negative_balances&&Number(balance?.current_balance??0)<debit)return{error:"The selected account does not have enough money"};
  let recorded=false;for(const allocation of allocations){const{error}=await db.rpc("record_tax_payment",{p_profile_id:DEFAULT_PROFILE_ID,p_liability_id:allocation.id,p_account_id:v.accountId,p_amount:allocation.amount.toFixed(4),p_currency:"PKR",p_rate:settings.usd_to_pkr_rate,p_date:v.date,p_notes:v.notes||`Combined ${v.taxPercentage}% tax payment`});if(error){if(recorded)revalidatePath("/","layout");return{updated:recorded,error:recorded?`Part of the payment was recorded. Refresh and pay the remaining balance. ${error.message}`:error.message};}recorded=true;}
  revalidatePath("/","layout");return{ok:true};
}

function DecimalMin(a:ReturnType<typeof decimal>,b:ReturnType<typeof decimal>){return a.lte(b)?a:b}

export async function saveLoanEntry(_:ActionState,form:FormData):Promise<ActionState>{
  await requireSession();
  const parsed=loanEntrySchema.safeParse({entryId:text(form,"entryId")||undefined,entryType:text(form,"entryType"),contactId:text(form,"contactId")||undefined,personName:text(form,"personName"),accountId:text(form,"accountId"),amount:text(form,"amount"),currency:text(form,"currency"),date:text(form,"date"),exchangeRate:text(form,"exchangeRate"),notes:text(form,"notes")});
  if(!parsed.success)return{error:parsed.error.issues[0]?.message??"Check the loan entry"};
  const v=parsed.data,db=getSupabaseAdmin();let existing:{entry_type:"lend"|"repayment";contact_id:string;transaction_id:string;account_id:string;amount_pkr:string;amount_usd:string}|null=null;
  if(v.entryId){const{data,error}=await db.from("loan_entries").select("entry_type,contact_id,transaction_id,transactions(account_id,amount_pkr,amount_usd)").eq("id",v.entryId).eq("profile_id",DEFAULT_PROFILE_ID).maybeSingle();if(error||!data)return{error:"Loan entry not found"};const relation=data.transactions as unknown as{account_id:string;amount_pkr:string;amount_usd:string}|Array<{account_id:string;amount_pkr:string;amount_usd:string}>|null;const transaction=Array.isArray(relation)?relation[0]:relation;if(!transaction)return{error:"Linked loan transaction not found"};existing={entry_type:data.entry_type as"lend"|"repayment",contact_id:data.contact_id,transaction_id:data.transaction_id,...transaction};if(existing.entry_type!==v.entryType)return{error:"Loan entry type cannot be changed while editing"};}
  let contact:{id:string;name:string}|null=null;
  if(v.contactId){const{data}=await db.from("loan_contacts").select("id,name").eq("id",v.contactId).eq("profile_id",DEFAULT_PROFILE_ID).single();contact=data;}
  else{const name=v.personName.trim();const{data:existing}=await db.from("loan_contacts").select("id,name").eq("profile_id",DEFAULT_PROFILE_ID).eq("name_key",name.toLocaleLowerCase()).maybeSingle();contact=existing;if(!contact&&v.entryType==="lend"){const{data,error}=await db.from("loan_contacts").insert({profile_id:DEFAULT_PROFILE_ID,name}).select("id,name").single();if(error)return{error:error.message};contact=data;}}
  if(!contact)return{error:v.entryType==="repayment"?"Choose an existing person for a repayment":"Unable to find or create this person"};
  const converted=convertMoney(v.amount,v.currency,v.exchangeRate);
  const balanceWithout=async(contactId:string)=>{let query=db.from("loan_entries").select("entry_type,amount_pkr").eq("contact_id",contactId).eq("profile_id",DEFAULT_PROFILE_ID);if(v.entryId)query=query.neq("id",v.entryId);const{data,error}=await query;if(error)throw error;return decimal(calculateLoanOutstanding((data??[]).map(entry=>({entryType:entry.entry_type==="lend"?"lend" as const:"repayment" as const,amountPkr:entry.amount_pkr}))))};
  let baseOutstanding:ReturnType<typeof decimal>;try{baseOutstanding=await balanceWithout(contact.id)}catch(error){return{error:error instanceof Error?error.message:"Unable to check the loan balance"}};
  if(v.entryType==="repayment"&&decimal(converted.amountPkr).gt(baseOutstanding))return{error:`Repayment exceeds ${contact.name}'s outstanding balance`};
  if(v.entryType==="lend"&&baseOutstanding.plus(converted.amountPkr).lt(0))return{error:"Loan amount cannot be less than repayments already recorded"};
  if(existing&&existing.contact_id!==contact.id){let oldOutstanding:ReturnType<typeof decimal>;try{oldOutstanding=await balanceWithout(existing.contact_id)}catch(error){return{error:error instanceof Error?error.message:"Unable to check the original person"}}if(oldOutstanding.lt(0))return{error:"This loan cannot be moved because its original person has repayments linked to it"};}
  if(v.entryType==="lend"){
    const{data:balance}=await db.from("account_balances").select("current_balance,default_currency").eq("id",v.accountId).eq("profile_id",DEFAULT_PROFILE_ID).single();
    const{data:settings}=await db.from("app_settings").select("allow_negative_balances").eq("profile_id",DEFAULT_PROFILE_ID).single();
    const debit=balance?.default_currency==="USD"?decimal(converted.amountUsd):decimal(converted.amountPkr);const restored=existing?.account_id===v.accountId?(balance?.default_currency==="USD"?decimal(existing.amount_usd):decimal(existing.amount_pkr)):decimal(0);if(!settings?.allow_negative_balances&&decimal(balance?.current_balance??0).plus(restored).lt(debit))return{error:"The selected account does not have enough money"};
  }
  const transactionType=v.entryType==="lend"?"loan_out":"loan_repayment";const description=v.entryType==="lend"?`Loan to ${contact.name}`:`Loan repayment from ${contact.name}`;
  if(existing){const{error:txError}=await db.from("transactions").update({account_id:v.accountId,transaction_date:v.date,original_amount:v.amount,original_currency:v.currency,exchange_rate:v.exchangeRate,amount_pkr:converted.amountPkr,amount_usd:converted.amountUsd,description,notes:v.notes||null}).eq("id",existing.transaction_id).eq("profile_id",DEFAULT_PROFILE_ID);if(txError)return{error:txError.message};const{error}=await db.from("loan_entries").update({contact_id:contact.id,entry_date:v.date,original_amount:v.amount,original_currency:v.currency,exchange_rate:v.exchangeRate,amount_pkr:converted.amountPkr,amount_usd:converted.amountUsd,notes:v.notes||null}).eq("id",v.entryId!).eq("profile_id",DEFAULT_PROFILE_ID);if(error)return{error:`Linked transaction updated, but loan details failed: ${error.message}`};if(existing.contact_id!==contact.id){const{count}=await db.from("loan_entries").select("id",{count:"exact",head:true}).eq("contact_id",existing.contact_id);if(!count)await db.from("loan_contacts").delete().eq("id",existing.contact_id).eq("profile_id",DEFAULT_PROFILE_ID)}revalidatePath("/","layout");return{ok:true};}
  const{data:transaction,error:txError}=await db.from("transactions").insert({profile_id:DEFAULT_PROFILE_ID,account_id:v.accountId,type:transactionType,transaction_date:v.date,original_amount:v.amount,original_currency:v.currency,exchange_rate:v.exchangeRate,amount_pkr:converted.amountPkr,amount_usd:converted.amountUsd,description,notes:v.notes||null}).select("id").single();if(txError)return{error:txError.message};
  const{error}=await db.from("loan_entries").insert({profile_id:DEFAULT_PROFILE_ID,contact_id:contact.id,transaction_id:transaction.id,entry_type:v.entryType,entry_date:v.date,original_amount:v.amount,original_currency:v.currency,exchange_rate:v.exchangeRate,amount_pkr:converted.amountPkr,amount_usd:converted.amountUsd,notes:v.notes||null});
  if(error){await db.from("transactions").update({deleted_at:new Date().toISOString()}).eq("id",transaction.id);return{error:error.message};}
  revalidatePath("/","layout");return{ok:true};
}

export async function deleteLoanEntry(id:string){
  await requireSession();const db=getSupabaseAdmin();const{data:entry}=await db.from("loan_entries").select("transaction_id,contact_id").eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID).maybeSingle();if(!entry)return;const{error}=await db.from("transactions").delete().eq("id",entry.transaction_id).eq("profile_id",DEFAULT_PROFILE_ID).in("type",["loan_out","loan_repayment"]);if(error)throw new Error(error.message);const{count}=await db.from("loan_entries").select("id",{count:"exact",head:true}).eq("contact_id",entry.contact_id);if(!count)await db.from("loan_contacts").delete().eq("id",entry.contact_id).eq("profile_id",DEFAULT_PROFILE_ID);revalidatePath("/","layout");
}

export async function saveAccount(_:ActionState,form:FormData):Promise<ActionState>{
  await requireSession(); const parsed=accountSchema.safeParse({id:text(form,"id")||undefined,name:text(form,"name"),type:text(form,"type"),currency:text(form,"currency"),openingBalance:text(form,"openingBalance"),icon:text(form,"icon"),notes:text(form,"notes")});
  if(!parsed.success)return{error:parsed.error.issues[0]?.message??"Check the account"}; const v=parsed.data;
  const row={profile_id:DEFAULT_PROFILE_ID,name:v.name,account_type:v.type,default_currency:v.currency,opening_balance:v.openingBalance,icon:v.icon||null,notes:v.notes||null};
  const q=v.id?getSupabaseAdmin().from("accounts").update(row).eq("id",v.id):getSupabaseAdmin().from("accounts").insert(row); const{error}=await q;
  if(error)return{error:error.message};revalidatePath("/","layout");return{ok:true};
}

export async function saveSettings(_:ActionState,form:FormData):Promise<ActionState>{
  await requireSession(); const parsed=settingsSchema.safeParse({appName:text(form,"appName"),defaultCurrency:text(form,"defaultCurrency"),taxPercentage:text(form,"taxPercentage"),dateFormat:text(form,"dateFormat"),allowNegativeBalances:form.get("allowNegativeBalances")==="on",theme:text(form,"theme")});
  if(!parsed.success)return{error:parsed.error.issues[0]?.message??"Check the settings"};const v=parsed.data;
  const{error}=await getSupabaseAdmin().from("app_settings").update({app_name:v.appName,default_currency:v.defaultCurrency,tax_percentage:v.taxPercentage,date_format:v.dateFormat,allow_negative_balances:v.allowNegativeBalances,theme:v.theme}).eq("profile_id",DEFAULT_PROFILE_ID);
  if(error)return{error:error.message};revalidatePath("/","layout");return{ok:true};
}

export async function saveCategory(_:ActionState,form:FormData):Promise<ActionState>{
  await requireSession();const id=text(form,"id");const name=text(form,"name").trim();if(!name||name.length>80)return{error:"Enter a category name"};
  const row={profile_id:DEFAULT_PROFILE_ID,name,icon:text(form,"icon")||"Shapes"};const q=id?getSupabaseAdmin().from("expense_categories").update(row).eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID):getSupabaseAdmin().from("expense_categories").insert(row);const{error}=await q;
  if(error)return{error:error.message};revalidatePath("/settings");return{ok:true};
}

export async function saveSource(_:ActionState,form:FormData):Promise<ActionState>{
  await requireSession();const id=text(form,"id");const name=text(form,"name").trim();if(!name||name.length>80)return{error:"Enter a source name"};
  const row={profile_id:DEFAULT_PROFILE_ID,name};const q=id?getSupabaseAdmin().from("income_sources").update(row).eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID):getSupabaseAdmin().from("income_sources").insert(row);const{error}=await q;
  if(error)return{error:error.message};revalidatePath("/settings");return{ok:true};
}

export async function archiveEntity(table:"accounts"|"expense_categories"|"income_sources",id:string){
  await requireSession();await getSupabaseAdmin().from(table).update({is_archived:true}).eq("id",id).eq("profile_id",DEFAULT_PROFILE_ID);revalidatePath("/settings");
}

export async function logout(){await requireSession();redirect("/api/auth/logout");}
