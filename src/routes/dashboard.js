import {Router} from 'express';
import {protect} from '../middleware/auth.js';
import {Product,Sale,Customer,Supplier,Expense,PhoneUnit,RepairJob,Payment,ReturnRecord,UkAccount} from '../models/index.js';

const router=Router();
router.use(protect);

router.get('/',(req,res,next)=>{
  if(['admin','manager','accountant'].includes(req.user.role)||req.user.permissions?.includes('*')) return next();
  return res.status(403).json({message:'Dashboard financial overview is restricted for this role'});
}, async(req,res,next)=>{
  try{
    const todayStart = new Date();
    todayStart.setHours(0,0,0,0);
    const todayEnd = new Date();
    todayEnd.setHours(23,59,59,999);

    const monthStart = new Date(new Date().getFullYear(), new Date().getMonth(), 1);
    const monthEnd = new Date();

    const [
      salesTodayData,
      salesMonthData,
      expensesTodayData,
      expensesMonthData,
      productsCount,
      customersCount,
      suppliersCount,
      lowStockList,
      phonesInStock,
      repairsPending,
      recentInvoices,
      productStockValuation,
      phoneStockValuation,
      refundsTodayData,
      refundsMonthData,
      ukAccountsList,
      ukAccountsAgg
    ] = await Promise.all([
      // Today Sales & Cost: Only non-void, non-repair sales
      Sale.aggregate([
        { $match: { status: { $in: ['posted', 'partially_returned'] }, type: { $ne: 'repair' }, createdAt: { $gte: todayStart, $lte: todayEnd } } },
        { $group: {
            _id: null,
            total: { $sum: '$total' },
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
      // Month Sales & Cost: Only non-void, non-repair sales
      Sale.aggregate([
        { $match: { status: { $in: ['posted', 'partially_returned'] }, type: { $ne: 'repair' }, createdAt: { $gte: monthStart, $lte: monthEnd } } },
        { $group: {
            _id: null,
            total: { $sum: '$total' },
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
      // Today Expenses
      Expense.aggregate([
        { $match: { date: { $gte: todayStart, $lte: todayEnd } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      // Month Expenses
      Expense.aggregate([
        { $match: { date: { $gte: monthStart, $lte: monthEnd } } },
        { $group: { _id: null, total: { $sum: '$amount' } } }
      ]),
      Product.countDocuments({ active: true }),
      Customer.countDocuments({ active: true }),
      Supplier.countDocuments({ active: true }),
      Product.find({ active: true, $expr: { $lte: ['$quantity', '$minStock'] } }).limit(6).select('name quantity minStock sku price'),
      PhoneUnit.countDocuments({ status: 'in_stock' }),
      RepairJob.countDocuments({ status: { $nin: ['delivered', 'cancelled'] } }),
      Sale.find({ status: { $in: ['posted', 'partially_returned'] }, type: { $ne: 'repair' } }).populate('customer', 'name').sort({ createdAt: -1 }).limit(6).select('invoiceNo total paid balance status createdAt customer'),
      // Total Product Quantity & Inventory Worth
      Product.aggregate([
        { $match: { active: true } },
        { $group: { _id: null, totalQty: { $sum: '$quantity' }, totalWorth: { $sum: { $multiply: ['$quantity', '$cost'] } } } }
      ]),
      // Total Phone Inventory Worth
      PhoneUnit.aggregate([
        { $match: { status: 'in_stock' } },
        { $group: { _id: null, totalWorth: { $sum: '$cost' } } }
      ]),
      // Today Returns: Total refunded value & returned items cost
      ReturnRecord.aggregate([
        { $match: { createdAt: { $gte: todayStart, $lte: todayEnd } } },
        { $group: {
            _id: null,
            totalRefund: { $sum: '$refundAmount' },
            totalReturnedCost: { $sum: { $sum: '$items.cost' } }
        }}
      ]),
      // Month Returns: Total refunded value & returned items cost
      ReturnRecord.aggregate([
        { $match: { createdAt: { $gte: monthStart, $lte: monthEnd } } },
        { $group: {
            _id: null,
            totalRefund: { $sum: '$refundAmount' },
            totalReturnedCost: { $sum: { $sum: '$items.cost' } }
        }}
      ]),
      // UK Accounts: latest sold-account records (customer, phone, account, amount)
      UkAccount.find().sort({ createdAt: -1 }).limit(10).select('name phone account amount'),
      // UK Accounts: total sales amount & record count
      UkAccount.aggregate([
        { $group: { _id: null, total: { $sum: '$amount' }, count: { $sum: 1 } } }
      ])
    ]);

    const sToday = salesTodayData[0] || { total: 0, count: 0, paid: 0, cost: 0 };
    const sMonth = salesMonthData[0] || { total: 0, count: 0, paid: 0, cost: 0 };
    const expToday = expensesTodayData[0]?.total || 0;
    const expMonth = expensesMonthData[0]?.total || 0;
    const refundsToday = refundsTodayData[0]?.totalRefund || 0;
    const returnedCostToday = refundsTodayData[0]?.totalReturnedCost || 0;
    const refundsMonth = refundsMonthData[0]?.totalRefund || 0;
    const returnedCostMonth = refundsMonthData[0]?.totalReturnedCost || 0;

    // Net Sales & Cash: Since original sale total is already reduced by returned line total,
    // sToday.total and sToday.paid already reflect the exact adjusted sale revenue!
    // But for direct refund records (not exchanges), if sale was not updated or for cash refunds out:
    const netSalesToday = Math.max(0, sToday.total);
    const netSalesMonth = Math.max(0, sMonth.total);

    // Adjusted COGS
    const netCostToday = Math.max(0, sToday.cost);
    const netCostMonth = Math.max(0, sMonth.cost);

    // Cash Collected Today
    const netPaidToday = Math.max(0, sToday.paid);

    const todayGrossProfit = Math.max(0, netSalesToday - netCostToday);
    const todayNetProfit = todayGrossProfit - expToday;

    const monthGrossProfit = Math.max(0, netSalesMonth - netCostMonth);
    const monthNetProfit = monthGrossProfit - expMonth;

    const totalStockQty = (productStockValuation[0]?.totalQty || 0) + phonesInStock;
    const totalStockValue = (productStockValuation[0]?.totalWorth || 0) + (phoneStockValuation[0]?.totalWorth || 0);

    res.json({
      salesToday: {
        ...sToday,
        total: netSalesToday,
        paid: netPaidToday,
        cost: netCostToday,
        refundsToday
      },
      todayProfit: {
        gross: todayGrossProfit,
        net: todayNetProfit
      },
      monthSales: netSalesMonth,
      monthProfit: {
        gross: monthGrossProfit,
        net: monthNetProfit
      },
      expensesToday: expToday,
      expensesMonth: expMonth,
      stockSummary: {
        totalUnits: totalStockQty,
        totalValuation: totalStockValue,
        phoneUnits: phonesInStock,
        accessoryUnits: productStockValuation[0]?.totalQty || 0
      },
      products: productsCount,
      customers: customersCount,
      suppliers: suppliersCount,
      lowStock: lowStockList,
      phones: phonesInStock,
      repairs: repairsPending,
      recent: recentInvoices,
      ukAccounts: {
        totalAmount: ukAccountsAgg[0]?.total || 0,
        count: ukAccountsAgg[0]?.count || 0,
        list: ukAccountsList
      }
    });
  }catch(e){
    next(e);
  }
});

export default router;
