(() => {
"use strict";

const API = "/api";
const MONTHS = ["መስከረም","ጥቅምት","ኅዳር","ታኅሣሥ","ጥር","የካቲት","መጋቢት","ሚያዝያ","ግንቦት","ሰኔ","ሐምሌ","ነሐሴ","ጳጉሜን"];
const EPOCH = 1724221;
const $ = id => document.getElementById(id);
const money = n => `${Number(n || 0).toLocaleString("en-US",{minimumFractionDigits:2,maximumFractionDigits:2})} ብር`;
const esc = s => String(s ?? "").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

function show(message,error=false) {
 const el=$("resaleStatus");
 el.textContent=message;
 el.style.display="block";
 el.style.background=error?"#fde8e7":"#e6f4ea";
 el.style.color=error?"#8a1c13":"#14532d";
 el.scrollIntoView({behavior:"smooth",block:"nearest"});
}

async function api(url,options={}) {
 const response=await fetch(url,options);
 let data;
 try { data=await response.json(); }
 catch (_) { throw new Error(`Server የማይነበብ ምላሽ ሰጥቷል (${response.status})`); }
 if(!response.ok || data.success===false) throw new Error(data.error||`ጥያቄው አልተሳካም (${response.status})`);
 return data;
}

function gregorianToJDN(y,m,d) {
 const a=Math.floor((14-m)/12), yy=y+4800-a, mm=m+12*a-3;
 return d+Math.floor((153*mm+2)/5)+365*yy+Math.floor(yy/4)-Math.floor(yy/100)+Math.floor(yy/400)-32045;
}
function jdnToEthiopian(jdn) {
 const year=Math.floor((4*(jdn-EPOCH)+1463)/1461);
 const first=EPOCH+365*(year-1)+Math.floor((year-1)/4);
 const month=Math.floor((jdn-first)/30)+1;
 const day=jdn-(first+30*(month-1))+1;
 return {year,month,day};
}
function ethiopianToJDN(y,m,d) {
 return EPOCH+365*(y-1)+Math.floor((y-1)/4)+30*(m-1)+d-1;
}
function jdnToGregorian(jdn) {
 const a=jdn+32044,b=Math.floor((4*a+3)/146097),c=a-Math.floor(146097*b/4);
 const d=Math.floor((4*c+3)/1461),e=c-Math.floor(1461*d/4),m=Math.floor((5*e+2)/153);
 return {
  year:100*b+d-4800+Math.floor(m/10),
  month:m+3-12*Math.floor(m/10),
  day:e-Math.floor((153*m+2)/5)+1
 };
}
function monthDays(y,m) { return m===13?(y%4===3?6:5):30; }
function toISO(y,m,d) {
 const g=jdnToGregorian(ethiopianToJDN(y,m,d));
 return `${g.year}-${String(g.month).padStart(2,"0")}-${String(g.day).padStart(2,"0")}`;
}
function todayEthiopian() {
 const d=new Date();
 return jdnToEthiopian(gregorianToJDN(d.getFullYear(),d.getMonth()+1,d.getDate()));
}

function installDate(input) {
 if(!input || input.dataset.etReady) return;
 input.dataset.etReady="1";
 input.type="hidden";
 input.required=false;
 const today=todayEthiopian();
 const wrap=document.createElement("div");
 wrap.className="resale-grid";
 wrap.style.gridTemplateColumns="repeat(3,minmax(0,1fr))";

 function field(label,id) {
  const box=document.createElement("label");
  box.className="resale-field";
  box.textContent=label;
  const select=document.createElement("select");
  select.id=input.id+"_"+id;
  box.appendChild(select);
  wrap.appendChild(box);
  return select;
 }

 const day=field("ቀን","day");
 const month=field("ወር","month");
 const year=field("ዓመት","year");

 MONTHS.forEach((name,i)=>month.add(new Option(name,String(i+1))));
 for(let y=today.year-15;y<=today.year+5;y++) year.add(new Option(String(y),String(y)));

 month.value=String(today.month);
 year.value=String(today.year);

 function update() {
  const old=Number(day.value)||today.day;
  day.replaceChildren();
  const max=monthDays(Number(year.value),Number(month.value));
  for(let d=1;d<=max;d++) day.add(new Option(String(d),String(d)));
  day.value=String(Math.min(old,max));
  input.value=toISO(Number(year.value),Number(month.value),Number(day.value));
 }
 month.addEventListener("change",update);
 year.addEventListener("change",update);
 day.addEventListener("change",update);
 input.parentNode.insertBefore(wrap,input);
 update();
}

function installTime(input) {
 if(!input || input.dataset.timeReady) return;
 input.dataset.timeReady="1";
 input.type="hidden";
 input.required=false;
 const wrap=document.createElement("div");
 wrap.className="resale-grid";
 wrap.style.gridTemplateColumns="repeat(3,minmax(0,1fr))";

 function field(label,id,values) {
  const box=document.createElement("label");
  box.className="resale-field";
  box.textContent=label;
  const select=document.createElement("select");
  select.id=input.id+"_"+id;
  values.forEach(v=>select.add(new Option(v[0],v[1])));
  box.appendChild(select);
  wrap.appendChild(box);
  return select;
 }

 const hour=field("ሰዓት","hour",Array.from({length:12},(_,i)=>[String(i+1),String(i+1)]));
 const minute=field("ደቂቃ","minute",Array.from({length:60},(_,i)=>[String(i).padStart(2,"0"),String(i).padStart(2,"0")]));
 const period=field("ጠዋት / ከሰዓት","period",[["ጠዋት","AM"],["ከሰዓት","PM"]]);

 function update() {
  let h=Number(hour.value)%12;
  if(period.value==="PM") h+=12;
  input.value=String(h).padStart(2,"0")+":"+minute.value;
 }
 [hour,minute,period].forEach(s=>s.addEventListener("change",update));
 input.parentNode.insertBefore(wrap,input);
 update();
}

let products=[],suppliers=[],purchases=[];
let editingProductId=null;

async function loadProducts() {
 const data=await api(`${API}/resale-products`);
 products=data.products||[];
 const select=$("purchaseProductId");
 select.replaceChildren(new Option("ምርት ይምረጡ",""));
 products.filter(p=>p.status==="active").forEach(p=>select.add(new Option(`${p.productName} (Pack: ${p.packSize} pcs)`,p.id)));

 const saleSelect=$("resaleSaleProductId");
 saleSelect.replaceChildren(new Option("ምርት ይምረጡ",""));
 products.filter(p=>p.status==="active" && Number(p.stock)>0)
  .forEach(p=>saleSelect.add(new Option(`${p.productName} (${Number(p.stock)} pcs)`,p.id)));

 updateSaleTotal();

 const list=$("resaleProductsList");
 if(!products.length) {
  list.innerHTML="<p>ገና ምርት አልተመዘገበም።</p>";
  return;
 }
 list.innerHTML=products.map(p=>`
  <article class="resale-item">
   <h3>${esc(p.productName)}</h3>
   <p>ምድብ፦ ${esc(p.category)}</p>
   <p>በፓኬት፦ ${Number(p.packSize)||0} pcs</p>
   <p>ክምችት፦ <strong>${Number(p.stock)||0} pcs</strong></p>
   <p>ሁኔታ፦ ${p.status==="active"?"ንቁ":"የተቋረጠ"}</p>
   ${p.description?`<p>${esc(p.description)}</p>`:""}
   <button type="button" class="resale-button resale-secondary" data-resale-action="edit" data-product-id="${esc(p.id)}">አስተካክል</button>
   <button type="button" class="resale-button resale-secondary" data-resale-action="status" data-product-id="${esc(p.id)}">${p.status==="active"?"አቁም":"አንቃ"}</button>
  </article>`).join("");
}

async function loadSuppliers() {
 const data=await api(`${API}/suppliers`);
 suppliers=data.suppliers||[];
 const select=$("purchaseSupplierId");
 suppliers.forEach(s=>select.add(new Option(s.name||s.supplierName||s.id,s.id)));
}

function displayDate(value) {
 if(!value) return "—";
 const d=new Date(`${String(value).slice(0,10)}T12:00:00`);
 if(Number.isNaN(d.getTime())) return esc(value);
 const e=jdnToEthiopian(gregorianToJDN(d.getFullYear(),d.getMonth()+1,d.getDate()));
 return `${e.day} ${MONTHS[e.month-1]} ${e.year}`;
}

async function loadHistory() {
 const data=await api(`${API}/resale-purchases`);
 purchases=data.purchases||[];
 const body=$("resalePurchaseHistory");
 if(!purchases.length) {
  body.innerHTML='<tr><td colspan="12">ገና የግዢ ታሪክ የለም።</td></tr>';
  return;
 }
 body.innerHTML=purchases.map((p,i)=>{
  const hasPaymentEvidence=Boolean(p.supplierId);
  const paid=hasPaymentEvidence ? Number(p.supplierPaidAmount) : null;
  const due=hasPaymentEvidence ? Number(p.supplierDueAmount) : null;
  const paymentStatus=hasPaymentEvidence
   ? ({paid:"ሙሉ ተከፍሏል",partial:"ከፊል ተከፍሏል",unpaid:"አልተከፈለም"}[p.supplierPaymentStatus] || "ያልታወቀ")
   : "አልተረጋገጠም";
  const paymentAction=hasPaymentEvidence
   ? `<button type="button" class="resale-button resale-secondary" data-payment-action="open" data-purchase-id="${esc(p.id)}" data-supplier-id="${esc(p.supplierId)}">ክፍያ ክፈት</button>`
   : `<span class="resale-muted">አቅራቢ አልተረጋገጠም</span>`;
  return `
  <tr>
   <td>${purchases.length-i}</td>
   <td>${displayDate(p.purchaseDate)}</td>
   <td>${esc(p.productName)}</td>
   <td>${Number(p.enteredQuantity)||0} ${esc(p.enteredUnit||"pcs")}</td>
   <td>${money(p.enteredUnitCost)}</td>
   <td>${money(p.totalCost)}</td>
   <td>${paid===null || !Number.isFinite(paid) ? "—" : money(paid)}</td>
   <td>${due===null || !Number.isFinite(due) ? "—" : money(due)}</td>
   <td>${paymentStatus}</td>
   <td>${esc(p.supplierName||p.supplier||"—")}</td>
   <td>${paymentAction}</td>
   <td><button type="button" class="resale-button resale-secondary"
    data-resale-trash-kind="purchase" data-record-id="${esc(p.id)}">ወደ Trash</button></td>
  </tr>`;
 }).join("");
}

let activePaymentPurchase=null;
let pendingResaleSupplierPayment=null;

async function loadResalePaymentHistory(purchaseId) {
 const box=$("resalePaymentHistory");
 box.textContent="የክፍያ ታሪክ በመጫን ላይ...";
 const data=await api(`${API}/resale-purchases/${encodeURIComponent(purchaseId)}/payments`);
 const payments=Array.isArray(data.payments)?data.payments:[];
 if(!payments.length) {
  box.innerHTML="<p>ለዚህ ግዢ የተመዘገበ ክፍያ የለም።</p>";
  return;
 }
 box.innerHTML=payments.map(payment=>{
  const receiptUrl=String(payment.receiptUrl||"");
  const safeReceipt=receiptUrl.startsWith("/uploads/payment-receipts/")
   && !receiptUrl.includes("..")
   && !receiptUrl.includes("\\\\")
   && !/[?#]/.test(receiptUrl);
  const receipt=safeReceipt
   ? `<p><a href="${esc(receiptUrl)}" target="_blank" rel="noopener">ደረሰኝ ክፈት</a></p><img src="${esc(receiptUrl)}" alt="የክፍያ ደረሰኝ" loading="lazy" style="max-width:140px;max-height:140px;object-fit:contain">`
   : "";
  return `<article class="resale-item">
   <strong>${money(payment.amount)} ብር</strong>
   <p>ቀን፦ ${displayDate(payment.paymentDate)} | ሰዓት፦ ${esc(payment.paymentTime||"—")}</p>
   <p>ማስታወሻ፦ ${esc(payment.notes||"—")}</p>
   ${receipt}
  </article>`;
 }).join("");
}

function updateTotal() {
 const q=Number($("purchaseQuantity").value);
 const c=Number($("purchaseUnitCost").value);
 $("purchaseTotalPreview").textContent=`ጠቅላላ የግዢ ዋጋ፦ ${q>0&&c>0?money(q*c):"—"}`;
}
async function loadSalesHistory() {
 const body=$("resaleSalesHistory");
 const list=products.filter(p=>p&&p.id);
 if(!list.length) {
  body.innerHTML='<tr><td colspan="9">ገና የሽያጭ ታሪክ የለም።</td></tr>';
  return;
 }
 const groups=await Promise.all(list.map(async p=>{
  const data=await api(`${API}/resale-products/${encodeURIComponent(p.id)}/sales`);
  return data.sales||[];
 }));
 const sales=groups.flat().sort((a,b)=>
  String(b.createdAt||b.saleDate||"").localeCompare(String(a.createdAt||a.saleDate||""))
 );
 if(!sales.length) {
  body.innerHTML='<tr><td colspan="9">ገና የሽያጭ ታሪክ የለም።</td></tr>';
  return;
 }
 body.innerHTML=sales.map((sale,i)=>`<tr>
  <td>${sales.length-i}</td>
  <td>${displayDate(sale.saleDate)}</td>
  <td>${esc(sale.productName||"—")}</td>
  <td>${Number(sale.quantity)||0} pcs</td>
  <td>${money(sale.salePrice)}</td>
  <td>${money(sale.totalSales)}</td>
  <td>${money(sale.received)}</td>
  <td>${money(sale.receivable)}</td>
  <td><button type="button" class="resale-button resale-secondary"
   data-resale-trash-kind="sale" data-record-id="${esc(sale.id)}">ወደ Trash</button></td>
 </tr>`).join("");
}

function updateSaleTotal() {
 const productId=$("resaleSaleProductId").value;
 const product=products.find(p=>p.id===productId);
 const q=Number($("resaleSaleQuantity").value);
 const price=Number(product?.calculatedSellPrice);
 $("resaleSalePrice").value=Number.isFinite(price)&&price>0?price.toFixed(2):"";
 const total=q>0&&Number.isFinite(price)&&price>0
  ?Math.round((q*price+Number.EPSILON)*100)/100:0;
 $("resaleSaleTotalPreview").textContent=`ጠቅላላ የሽያጭ ዋጋ፦ ${total>0?money(total):"—"}`;
 const received=$("resaleSaleReceived");
 if(received.dataset.userEdited!=="1") received.value=total>0?total.toFixed(2):"0";
}

function requestId() {
 return window.crypto?.randomUUID?.() ||
 `resale-${Date.now()}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
}

document.addEventListener("DOMContentLoaded",async()=>{
 installDate($("purchaseDate"));
 installDate($("initialPaymentDate"));
 installDate($("resaleSaleDate"));
 installDate($("resalePaymentDate"));
 installTime($("initialPaymentTime"));
 installTime($("resalePaymentTime"));

 const productSubmit=$("resaleProductForm").querySelector('[type="submit"]');
 const cancelEdit=document.createElement("button");
 cancelEdit.type="button";
 cancelEdit.id="resaleProductCancelEdit";
 cancelEdit.className="resale-button resale-secondary";
 cancelEdit.textContent="አቋርጥ";
 cancelEdit.hidden=true;
 productSubmit.insertAdjacentElement("afterend",cancelEdit);

 function stopProductEdit() {
  editingProductId=null;
  $("resaleProductForm").reset();
  productSubmit.textContent="ምርቱን መዝግብ";
  cancelEdit.hidden=true;
 }
 cancelEdit.addEventListener("click",stopProductEdit);

 $("resaleProductsList").addEventListener("click",async event=>{
  const button=event.target.closest("button[data-resale-action]");
  if(!button) return;
  const product=products.find(p=>p.id===button.dataset.productId);
  if(!product) return;
  button.disabled=true;
  try {
   if(button.dataset.resaleAction==="edit") {
    editingProductId=product.id;
    $("resaleProductName").value=product.productName||"";
    $("resaleCategory").value=product.category||"";
    $("resalePackSize").value=product.packSize||"";
    $("resaleDescription").value=product.description||"";
    productSubmit.textContent="ለውጡን አስቀምጥ";
    cancelEdit.hidden=false;
    $("resaleProductForm").scrollIntoView({behavior:"smooth",block:"start"});
    show("የምርቱን መረጃ አስተካክለው ያስቀምጡ።");
   } else if(button.dataset.resaleAction==="status") {
    const status=product.status==="active"?"inactive":"active";
    await api(`${API}/resale-products/${encodeURIComponent(product.id)}/status`,{
     method:"PATCH",
     headers:{"Content-Type":"application/json"},
     body:JSON.stringify({status})
    });
    await loadProducts();
    show(status==="active"?"ምርቱ እንደገና ነቅቷል።":"ምርቱ ተቋርጧል።");
   }
  } catch(error) {
   show(error.message,true);
  } finally {
   button.disabled=false;
  }
 });

 ["purchaseQuantity","purchaseUnitCost"].forEach(id=>$(id).addEventListener("input",updateTotal));
 $("resaleSaleQuantity").addEventListener("input",updateSaleTotal);
 $("resaleSaleProductId").addEventListener("change",()=>{
  $("resaleSaleReceived").dataset.userEdited="";
  updateSaleTotal();
 });
 $("resaleSaleReceived").addEventListener("input",()=>{
  $("resaleSaleReceived").dataset.userEdited="1";
 });

 $("resaleSaleForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const button=event.submitter;
  if(button) button.disabled=true;
  try {
   const productId=$("resaleSaleProductId").value;
   const quantity=Number($("resaleSaleQuantity").value);
   const received=Number($("resaleSaleReceived").value);
   const saleDate=$("resaleSaleDate").value;
   if(!productId) throw new Error("ምርት ይምረጡ።");
   if(!Number.isSafeInteger(quantity)||quantity<=0) throw new Error("የሽያጭ ብዛት ትክክለኛ ሙሉ ቁጥር ይሁን።");
   if(!saleDate) throw new Error("የሽያጭ ቀን ይምረጡ።");
   if(!Number.isFinite(received)||received<0) throw new Error("የተቀበለ ክፍያ ትክክለኛ ይሁን።");
   const result=await api(`${API}/resale-products/${encodeURIComponent(productId)}/sales`,{
    method:"POST",
    headers:{"Content-Type":"application/json"},
    body:JSON.stringify({
     requestId:requestId(),quantity,saleDate,received,
     notes:$("resaleSaleNotes").value.trim()
    })
   });
   event.target.reset();
   $("resaleSaleReceived").dataset.userEdited="";
   $("resaleSalePrice").value="";
   $("resaleSaleTotalPreview").textContent="ጠቅላላ የሽያጭ ዋጋ፦ —";
   await loadProducts();
   await loadSalesHistory();
   show(`ሽያጩ ተመዝግቧል። ${Number(result.sale?.quantity||quantity)} pcs`);
  } catch(error) {
   show(error.message,true);
  } finally {
   if(button) button.disabled=false;
  }
 });

 $("resaleProductForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const button=event.submitter;
  if(button) button.disabled=true;
  try {
   const body={
    productName:$("resaleProductName").value.trim(),
    category:$("resaleCategory").value.trim(),
    packSize:Number($("resalePackSize").value),
    description:$("resaleDescription").value.trim()
   };
   if(editingProductId) {
    await api(`${API}/resale-products/${encodeURIComponent(editingProductId)}`,{
     method:"PATCH",
     headers:{"Content-Type":"application/json"},
     body:JSON.stringify(body)
    });
    editingProductId=null;
    $("resaleProductForm").querySelector('[type="submit"]').textContent="ምርቱን መዝግብ";
    $("resaleProductCancelEdit").hidden=true;
    show("የምርቱ መረጃ ተዘምኗል።");
   } else {
    await api(`${API}/resale-products`,{
     method:"POST",
     headers:{"Content-Type":"application/json"},
     body:JSON.stringify(body)
    });
    show("ምርቱ በትክክል ተመዝግቧል።");
   }
   event.target.reset();
   await loadProducts();
  } catch(error) {
   show(error.message,true);
  } finally {
   if(button) button.disabled=false;
  }
 });

 $("resalePurchaseForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const button=event.submitter;
  if(button) button.disabled=true;
  try {
   const productId=$("purchaseProductId").value;
   const quantity=Number($("purchaseQuantity").value);
   const unitCost=Number($("purchaseUnitCost").value);
   const paid=Number($("initialPaymentAmount").value||0);
   const supplierId=$("purchaseSupplierId").value;
   const receipt=$("purchaseReceipt").files[0];

   if(!productId) throw new Error("እባክዎ ምርት ይምረጡ።");
   if(!$("purchaseDate").value) throw new Error("የግዢ ቀን ይምረጡ።");
   if(paid>0&&!supplierId) throw new Error("ክፍያ ለመመዝገብ አቅራቢ መምረጥ ግዴታ ነው።");
   if(paid>0&&!$("initialPaymentDate").value) throw new Error("የክፍያ ቀን ይምረጡ።");
   if(receipt&&paid<=0) throw new Error("ደረሰኝ ለማያያዝ የተከፈለ መጠን ከዜሮ በላይ መሆን አለበት።");
   if(receipt&&receipt.size>5*1024*1024) throw new Error("የደረሰኝ ፋይል ከ5MB መብለጥ የለበትም።");

   const form=new FormData();
   form.append("requestId",requestId());
   form.append("enteredQuantity",String(quantity));
   form.append("enteredUnit",$("purchaseUnit").value);
   form.append("enteredUnitCost",String(unitCost));
   form.append("purchaseDate",$("purchaseDate").value);
   form.append("supplierId",supplierId);
   form.append("supplier",suppliers.find(s=>s.id===supplierId)?.name||"");
   form.append("notes",$("purchaseNotes").value.trim());
   form.append("initialPaymentAmount",String(paid));
   form.append("initialPaymentDate",$("initialPaymentDate").value);
   form.append("initialPaymentTime",$("initialPaymentTime").value);
   form.append("initialPaymentNotes",$("initialPaymentNotes").value.trim());
   if(receipt) form.append("receipt",receipt);

   const result=await api(`${API}/resale-products/${encodeURIComponent(productId)}/purchases`,{
    method:"POST",
    body:form
   });

   show(`ግዢው ተመዝግቧል። የተጨመረው ክምችት፦ ${Number(result.stock?.added||0)} pcs`);
   event.target.reset();
   window.location.reload();
  } catch(error) {
   show(error.message,true);
  } finally {
   if(button) button.disabled=false;
  }
 });



$("resalePurchaseHistory").addEventListener("click", async event => {
 const button = event.target.closest("button[data-resale-trash-kind='purchase']");
 if (!button) return;
 const id = button.dataset.recordId;
 if (!id || !window.confirm("የግዢ ታሪኩን ከዝርዝሩ ደብቀው ወደ Trash ማስገባት ይፈልጋሉ? ሂሳብና ክምችት አይቀየሩም።")) return;
 button.disabled = true;
 try {
  await api(`${API}/resale-purchases/${encodeURIComponent(id)}/trash`, { method: "POST" });
  show("የግዢ ታሪኩ ወደ Trash ገብቷል።");
  await loadHistory();
 } catch (error) {
  show(error.message, true);
  button.disabled = false;
 }
});

$("resalePurchaseHistory").addEventListener("click",async event=>{
  const button=event.target.closest("button[data-payment-action='open']");
  if(!button) return;

  const purchase=purchases.find(item=>item.id===button.dataset.purchaseId);
  if(!purchase || !purchase.supplierId) {
   show("የአቅራቢ መረጃ አልተረጋገጠም።",true);
   return;
  }

  activePaymentPurchase=purchase;
  $("resalePaymentPanel").hidden=false;
  $("resalePaymentPurchaseInfo").textContent=
   `${purchase.productName||"—"} — ${purchase.supplierName||purchase.supplier||"—"}`;
  $("resalePaymentPanel").scrollIntoView({behavior:"smooth",block:"start"});

  try {
   await loadResalePaymentHistory(purchase.id);
  } catch(error) {
   $("resalePaymentHistory").textContent=error.message;
   show(error.message,true);
  }
 });


$("resaleSalesHistory").addEventListener("click", async event => {
 const button = event.target.closest("button[data-resale-trash-kind='sale']");
 if (!button) return;
 const id = button.dataset.recordId;
 if (!id || !window.confirm("የሽያጭ ታሪኩን ከዝርዝሩ ደብቀው ወደ Trash ማስገባት ይፈልጋሉ? ሂሳብና ክምችት አይቀየሩም።")) return;
 button.disabled = true;
 try {
  await api(`${API}/resale-sales/${encodeURIComponent(id)}/trash`, { method: "POST" });
  show("የሽያጭ ታሪኩ ወደ Trash ገብቷል።");
  await loadSalesHistory();
 } catch (error) {
  show(error.message, true);
  button.disabled = false;
 }
});

$("resalePaymentClose").addEventListener("click",()=>{
  $("resalePaymentPanel").hidden=true;
  activePaymentPurchase=null;
 });

 $("resalePaymentForm").addEventListener("submit",async event=>{
  event.preventDefault();
  const formElement=event.currentTarget;
  const button=formElement.querySelector('[type="submit"]');
  if(button) button.disabled=true;

  try {
   const purchase=activePaymentPurchase;
   if(!purchase || !purchase.id || !purchase.supplierId) {
    throw new Error("ክፍያ ለመመዝገብ የተረጋገጠ ግዢና አቅራቢ ይምረጡ።");
   }

   const amount=Number($("resalePaymentAmount").value);
   const paymentDate=$("resalePaymentDate").value;
   const paymentTime=$("resalePaymentTime").value;
   const receipt=$("resalePaymentReceipt").files[0];

   if(!Number.isFinite(amount) || amount<=0) {
    throw new Error("የክፍያ መጠኑ ከዜሮ በላይ መሆን አለበት።");
   }
   if(!/^\d{4}-\d{2}-\d{2}$/.test(paymentDate)) {
    throw new Error("ትክክለኛ የክፍያ ቀን ይምረጡ።");
   }
   if(!/^([01]\d|2[0-3]):[0-5]\d$/.test(paymentTime)) {
    throw new Error("ትክክለኛ የክፍያ ሰዓት ይምረጡ።");
   }
   if(receipt && !receipt.type.startsWith("image/")) {
    throw new Error("የደረሰኝ ፋይሉ የምስል አይነት መሆን አለበት።");
   }
   if(receipt && receipt.size>5*1024*1024) {
    throw new Error("የደረሰኝ ፋይል ከ5MB መብለጥ የለበትም።");
   }

   const notes=$("resalePaymentNotes").value.trim();
   const paymentSignature=JSON.stringify([
    purchase.supplierId,
    purchase.id,
    "RESALE",
    Math.round((amount+Number.EPSILON)*100)/100,
    paymentDate,
    paymentTime,
    notes,
    receipt?[
     receipt.name,
     receipt.type,
     receipt.size,
     receipt.lastModified
    ]:null
   ]);

   if(
    !pendingResaleSupplierPayment ||
    pendingResaleSupplierPayment.signature!==paymentSignature
   ) {
    pendingResaleSupplierPayment={
     signature:paymentSignature,
     requestId:requestId()
    };
   }

   const paymentRequestId=pendingResaleSupplierPayment.requestId;
   const form=new FormData();
   form.append("requestId",paymentRequestId);
   form.append("purchaseId",purchase.id);
   form.append("purchaseType","RESALE");
   form.append("amount",String(amount));
   form.append("paymentDate",paymentDate);
   form.append("paymentTime",paymentTime);
   form.append("notes",notes);
   if(receipt) form.append("receipt",receipt);

   await api(`${API}/suppliers/${encodeURIComponent(purchase.supplierId)}/payments`,{
    method:"POST",
    body:form
   });

   if(pendingResaleSupplierPayment?.signature===paymentSignature) {
    pendingResaleSupplierPayment=null;
   }

   $("resalePaymentAmount").value="";
   $("resalePaymentNotes").value="";
   $("resalePaymentReceipt").value="";

   await loadHistory();
   activePaymentPurchase=purchases.find(item=>item.id===purchase.id)||purchase;
   await loadResalePaymentHistory(purchase.id);
   show("ክፍያው ተመዝግቧል።");
  } catch(error) {
   show(error.message,true);
  } finally {
   if(button) button.disabled=false;
  }
 });

 try {
  await Promise.all([loadProducts(),loadSuppliers(),loadHistory()]);
  await loadSalesHistory();
 } catch(error) {
  show(error.message,true);
 }
});
})();
