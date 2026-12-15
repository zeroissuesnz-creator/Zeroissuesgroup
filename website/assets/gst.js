const $=id=>document.getElementById(id),money=n=>new Intl.NumberFormat('en-NZ',{style:'currency',currency:'NZD'}).format(n),esc=s=>String(s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));const categories=['Sales','Accounting','Advertising','Assets / equipment','Computer expenses','Entertainment (review use %)','General expenses','Insurance','Interest / finance (check GST)','Motor vehicle','Office expenses','Rent','Repairs','Subscriptions','Telephone / internet','Travel','Wages (no GST)','Other'];
function add(){let tr=document.createElement('tr');tr.innerHTML=`<td><input type="date" data-k="date" aria-label="Transaction date"></td><td><input data-k="description" aria-label="Description"></td><td><select data-k="type" aria-label="Income or expense"><option value="expense">Expense</option><option value="income">Income</option></select></td><td><select data-k="category" aria-label="Category">${categories.map(c=>`<option>${c}</option>`).join('')}</select></td><td><input type="number" step="0.01" data-k="amount" aria-label="Amount"></td><td><select data-k="tax" aria-label="GST treatment"><option value="">Choose treatment</option><option value="15">15% GST</option><option value="zero">Zero-rated</option><option value="none">Exempt / no GST</option></select></td><td><input type="number" min="0" max="100" value="100" data-k="share" aria-label="Business use percentage"></td><td><button type="button">Remove</button></td>`;tr.querySelector('button').onclick=()=>{tr.remove();update()};tr.querySelectorAll('input,select').forEach(e=>e.addEventListener('input',update));tr.querySelectorAll('input').forEach(e=>e.autocomplete='off');$('transactions').append(tr)}
function update(){let rows=[],warnings=[],known=new Set(),y=+$('year').value,p=$('period').value;if(!Number.isInteger(y)||y<2001||y>2100){$('gst-results').innerHTML='';$('status').textContent='Enter a valid year.';return}document.querySelectorAll('#transactions tr').forEach((tr,i)=>{let r={};tr.querySelectorAll('[data-k]').forEach(e=>r[e.dataset.k]=e.value);if(!r.date&&!r.amount&&!r.description)return;let date=new Date(r.date+'T00:00:00Z');if(!r.date||!Number.isFinite(date.getTime())||date.toISOString().slice(0,10)!==r.date||r.amount===''||!Number.isFinite(+r.amount)||r.tax===''||r.share===''||!Number.isFinite(+r.share)||+r.share<0||+r.share>100){warnings.push('Row '+(i+1)+': complete date, amount, GST treatment and business use.');return}if(r.date<`${y-1}-04-01`||r.date>`${y}-03-31`){warnings.push('Row '+(i+1)+': date outside financial year.');return}let month=date.getUTCMonth(),period=Math.floor(((month+9)%12)/2);if(p!=='all'&&period!==+p)return;r.amount=+r.amount;r.share=+r.share;let k=JSON.stringify([r.date,r.amount,r.description,r.type]);if(known.has(k))warnings.push('Row '+(i+1)+': possible duplicate (included in totals).');known.add(k);rows.push(r)});let debit=+$('debit').value,credit=+$('credit').value;if(!Number.isFinite(debit)||debit<0||!Number.isFinite(credit)||credit<0){warnings.push('Adjustments must be non-negative GST amounts.');debit=credit=0}if((debit||credit)&&!$('adjustnote').value.trim())warnings.push('Add an explanation for the GST adjustments.');$('status').textContent=warnings.join(' ');let r=Calcs.gst(rows,debit,credit),groups={};rows.forEach(t=>{const k=t.type+' / '+t.category,g=groups[k]??={gross:0,gst:0};g.gross+=t.amount*t.share/100;g.gst+=t.tax==='15'?Calcs.round(t.amount*3/23*t.share/100):0});$('gst-results').innerHTML=`<div class="notice">${warnings.length?'Provisional totals: resolve the warnings above before using these figures.':'Workpaper totals for the selected period.'} Financial year ending 31 March ${y} · ${esc($('period').selectedOptions[0].textContent)}. ${rows.length} transactions included.</div><div class="grid">${[['Output GST',r.output],['Input GST',r.input],[r.net>=0?'Estimated GST to pay':'Estimated GST refund',Math.abs(r.net)]].map(([t,n])=>`<div class="card">${t}<div class="total">${money(n)}</div></div>`).join('')}</div><section class="panel"><p>Income (business portion): ${money(r.sales)} · Zero-rated income: ${money(r.zero)} · Expenses (business portion): ${money(r.purchases)}</p><p>Net GST = output GST + debit adjustments − input GST − credit adjustments. GST is rounded per transaction.</p><div class="scroll"><table><tr><th>Category</th><th>Business gross</th><th>GST</th></tr>${Object.entries(groups).map(([k,g])=>`<tr><td>${esc(k)}</td><td>${money(g.gross)}</td><td>${money(g.gst)}</td></tr>`).join('')}</table></div><h2>Year overview (transactions only)</h2><p>Select Full year to review annual transaction totals. Adjustments are separate for each year and period. Full year does not combine adjustments entered against individual periods.</p></section>`}
// Keep each combination separate in this tab, like the transaction rows.
const adjustmentFields = ['debit', 'credit', 'adjustnote'];
const emptyAdjustments = ['0', '0', ''];
const adjustmentsByPeriod = new Map();
let selectedAdjustmentKey;

function changeAdjustmentPeriod() {
  const year = $('year').valueAsNumber;
  const key = Number.isInteger(year) && year >= 2001 && year <= 2100
    ? `${year}:${$('period').value}`
    : null;
  if (key !== selectedAdjustmentKey) {
    selectedAdjustmentKey = key;
    const values = adjustmentsByPeriod.get(key) ?? emptyAdjustments;
    adjustmentFields.forEach((id, index) => {
      $(id).value = values[index];
      $(id).disabled = key === null;
    });
  }
  update();
}

function rememberAdjustments() {
  if (!selectedAdjustmentKey) return;
  adjustmentsByPeriod.set(selectedAdjustmentKey, adjustmentFields.map(id => $(id).value));
  update();
}

$('add').onclick = () => { add(); update(); };
$('year').addEventListener('input', changeAdjustmentPeriod);
$('period').addEventListener('change', changeAdjustmentPeriod);
adjustmentFields.forEach(id => $(id).addEventListener('input', rememberAdjustments));
add();
changeAdjustmentPeriod();
