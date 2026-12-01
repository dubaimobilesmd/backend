import {Router} from 'express';
import {Product,PhoneUnit,Customer,Supplier,Purchase,Payment,Expense,StockMovement,RepairJob,AuditLog,UsedPhoneAcquisition,ReturnRecord,LedgerEntry,Account,CashSession,WarrantyClaim,Notification,Setting,Category,Sale,InstallmentPlan,UkAccount} from '../models/index.js';
import {protect,allow} from '../middleware/auth.js';
const router=Router(); router.use(protect);
const resources={products:Product,phones:PhoneUnit,customers:Customer,suppliers:Supplier,purchases:Purchase,payments:Payment,expenses:Expense,stock:StockMovement,repairs:RepairJob,audit:AuditLog,'used-phones':UsedPhoneAcquisition,ledgers:LedgerEntry,accounts:Account,'cash-sessions':CashSession,warranty:WarrantyClaim,notifications:Notification,categories:Category,installments:InstallmentPlan,'uk-accounts':UkAccount};
const roleAccess={
  manager:{read:['*'],create:['*'],update:['*'],delete:['*']},
  cashier:{
    read:['products','phones','customers','sales','payments','repairs','returns','notifications','categories','uk-accounts'],
    create:['products','phones','sales','payments','customers','repairs','returns','categories','uk-accounts'],
    update:['products','phones','customers','repairs','notifications','uk-accounts'],
    delete:['products','phones']
  },
  inventory:{
    read:['products','phones','suppliers','purchases','stock','used-phones','categories'],
    create:['products','phones','suppliers','purchases','stock','used-phones','categories'],
    update:['products','phones','suppliers','used-phones','categories'],
    delete:['products','phones']
  },
  accountant:{
    read:['sales','purchases','customers','suppliers','payments','expenses','ledgers','accounts','cash-sessions','returns','reports','stock','uk-accounts'],
    create:['payments','expenses','ledgers','accounts'],
    update:['payments','expenses','accounts','cash-sessions'],
    delete:[]
  }
};
function guard(path,action){return (req,res,next)=>{const u=req.user;if(u.role==='admin'||u.permissions?.includes('*')||u.permissions?.includes(`${path}:${action}`))return next();const allowed=roleAccess[u.role]?.[action]||[];if(allowed.includes('*')||allowed.includes(path))return next();return res.status(403).json({message:`Your role cannot ${action} ${path}`});};}
const searchable=['name','sku','barcode','phone','imei1','imei2','brand','model','invoiceNo','reference','sellerName','jobNo','category','message'];
for(const [path,Model] of Object.entries(resources)){
 router.get('/'+path,guard(path,'read'),async(req,res,next)=>{try{const page=Math.max(1,Number(req.query.page)||1),limit=Math.min(100,Number(req.query.limit)||50),filter={};if(req.query.search){filter.$or=searchable.map(k=>({[k]:{$regex:String(req.query.search).slice(0,80),$options:'i'}}));}if(req.query.status)filter.status=req.query.status;if(req.query.active!==undefined)filter.active=req.query.active==='true';else if(['products','customers','suppliers','accounts','categories'].includes(path))filter.active={$ne:false};if(req.query.direction)filter.direction=req.query.direction;if(req.query.unread==='true')filter.read=false;const [items,total]=await Promise.all([Model.find(filter).sort({createdAt:-1}).skip((page-1)*limit).limit(limit),Model.countDocuments(filter)]);res.json({items,total,page,pages:Math.ceil(total/limit)});}catch(e){next(e)}});
 router.post('/'+path,guard(path,'create'),async(req,res,next)=>{try{if(['audit','stock','ledgers'].includes(path)&&req.user.role!=='admin')return res.status(403).json({message:'Only administrators can create these records'});const payload={...req.body};delete payload._id;delete payload.createdAt;delete payload.updatedAt;
 if(!payload.sku) delete payload.sku;
 if(!payload.barcode) delete payload.barcode;
 if(!payload.imei2) delete payload.imei2;
 if(path==='audit')payload.user=req.user._id; if(path==='payments'||path==='expenses'||path==='repairs'||path==='returns'||path==='warranty')payload.createdBy=req.user._id;const item=await Model.create(payload);if(path==='payments'&&item.customer)await LedgerEntry.create({accountType:'customer',accountId:item.customer,entryType:'payment',reference:item.reference,debit:0,credit:item.amount,description:'Customer payment',createdBy:req.user._id});res.status(201).json({item});}catch(e){next(e)}});
 router.get('/'+path+'/:id',guard(path,'read'),async(req,res,next)=>{try{const item=await Model.findById(req.params.id);if(!item)return res.status(404).json({message:'Record not found'});res.json({item});}catch(e){next(e)}});
 router.patch('/'+path+'/:id',guard(path,'update'),async(req,res,next)=>{try{const before=await Model.findById(req.params.id);if(!before)return res.status(404).json({message:'Record not found'});const patch={...req.body};['_id','createdAt','updatedAt','passwordHash','role','permissions'].forEach(k=>delete patch[k]);const item=await Model.findByIdAndUpdate(req.params.id,patch,{new:true,runValidators:true});await AuditLog.create({user:req.user._id,action:`${path}.updated`,entity:path,entityId:item._id,before:before.toObject(),after:item.toObject()});res.json({item});}catch(e){next(e)}});
 router.delete('/'+path+'/:id',guard(path,'delete'),async(req,res,next)=>{try{if(['audit','stock','ledgers'].includes(path))return res.status(403).json({message:'Posted audit/ledger records cannot be deleted.'});const item=await Model.findById(req.params.id);if(!item)return res.status(404).json({message:'Record not found'});if(['products','customers','suppliers','accounts','categories'].includes(path)){item.active=false;await item.save();return res.json({item,message:'Archived'});}await item.deleteOne();res.json({message:'Deleted'});}catch(e){next(e)}});
}
router.get('/settings',async(req,res,next)=>{try{const items=await Setting.find();res.json({items});}catch(e){next(e)}});
router.put('/settings',allow('admin'),async(req,res,next)=>{try{const entries=Object.entries(req.body||{});const items=await Promise.all(entries.map(([key,value])=>Setting.findOneAndUpdate({key},{key,value},{upsert:true,new:true,setDefaultsOnInsert:true})));res.json({items});}catch(e){next(e)}});
router.get('/ledgers/:type/:id',async(req,res,next)=>{try{const items=await LedgerEntry.find({accountType:req.params.type,accountId:req.params.id}).sort({date:1});res.json({items});}catch(e){next(e)}});
router.get('/reports/summary',guard('reports','read'),async(req,res,next)=>{try{const from=req.query.from?new Date(req.query.from):new Date(new Date().getFullYear(),new Date().getMonth(),1);const to=req.query.to?new Date(req.query.to):new Date();to.setHours(23,59,59,999);const [sales,purchases,expenses,receivables,payables,productStock,phoneStock]=await Promise.all([
  Sale.aggregate([
    { $match: { status: { $in: ['posted', 'partially_returned'] }, type: { $ne: 'repair' }, createdAt: { $gte: from, $lte: to } } },
    { $group: {
        _id: null,
        revenue: { $sum: '$total' },
        paid: { $sum: '$paid' },
        cost: { $sum: { $sum: {
          $map: {
            input: '$items',
            as: 'it',
            in: { $multiply: [{ $ifNull: ['$$it.cost', 0] }, { $ifNull: ['$$it.quantity', 1] }] }
          }
        }}},
        count: { $sum: 1 }
    }}
  ]),
  Purchase.aggregate([
    { $match: { createdAt: { $gte: from, $lte: to } } },
    { $group: { _id: null, total: { $sum: '$subtotal' }, paid: { $sum: '$paid' } } }
  ]),
  Expense.aggregate([
    { $match: { date: { $gte: from, $lte: to } } },
    { $group: { _id: null, total: { $sum: '$amount' } } }
  ]),
  Sale.aggregate([
    { $match: { status: { $in: ['posted', 'partially_returned'] }, type: { $ne: 'repair' }, balance: { $gt: 0 } } },
    { $group: { _id: null, total: { $sum: '$balance' } } }
  ]),
  Purchase.aggregate([
    { $match: { balance: { $gt: 0 } } },
    { $group: { _id: null, total: { $sum: '$balance' } } }
  ]),
  Product.aggregate([
    { $match: { active: true } },
    { $group: { _id: null, units: { $sum: '$quantity' }, value: { $sum: { $multiply: ['$quantity', '$cost'] } } } }
  ]),
  PhoneUnit.aggregate([
    { $match: { status: 'in_stock' } },
    { $group: { _id: null, units: { $sum: 1 }, value: { $sum: '$cost' } } }
  ])
]);
const s=sales[0]||{};
const netRevenue=Math.max(0, s.revenue || 0);
const netPaid=Math.max(0, s.paid || 0);
const netCost=Math.max(0, s.cost || 0);
const grossProfit=Math.max(0, netRevenue - netCost);
const totalExp=expenses[0]?.total||0;
const netProfit=grossProfit - totalExp;
const totalStockUnits=(productStock[0]?.units||0)+(phoneStock[0]?.units||0);
const totalStockVal=(productStock[0]?.value||0)+(phoneStock[0]?.value||0);

res.json({
  sales:netRevenue,
  paid:netPaid,
  cost:netCost,
  grossProfit,
  expenses:totalExp,
  netProfit,
  invoiceCount:s.count||0,
  purchases:purchases[0]?.total||0,
  receivables:receivables[0]?.total||0,
  payables:payables[0]?.total||0,
  stockUnits:totalStockUnits,
  stockValue:totalStockVal
});}catch(e){next(e)}});
export default router;
