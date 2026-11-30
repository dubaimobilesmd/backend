import { Router } from 'express';
import mongoose from 'mongoose';
import { ReturnRecord, Sale, Product, PhoneUnit, StockMovement, Payment, LedgerEntry, AuditLog, Setting } from '../models/index.js';
import { protect } from '../middleware/auth.js';

const router = Router();
router.use(protect);

const permit = (...roles) => (req, res, next) => {
  if (req.user.role === 'admin' || req.user.permissions?.includes('*') || roles.includes(req.user.role)) return next();
  return res.status(403).json({ message: 'Permission denied' });
};

// GET all returns
router.get('/', permit('admin', 'manager', 'cashier', 'accountant'), async (req, res, next) => {
  try {
    const page = Math.max(1, Number(req.query.page) || 1);
    const limit = Math.min(100, Number(req.query.limit) || 50);
    const [items, total] = await Promise.all([
      ReturnRecord.find().populate('sale customer exchangePhoneUnit createdBy', 'invoiceNo name phone brand model imei1').sort({ createdAt: -1 }).skip((page - 1) * limit).limit(limit),
      ReturnRecord.countDocuments()
    ]);
    res.json({ items, total, page, pages: Math.ceil(total / limit) });
  } catch (e) {
    next(e);
  }
});

// POST a return or exchange
router.post('/', permit('admin', 'manager', 'cashier'), async (req, res, next) => {
  try {
    const {
      sale: saleId,
      items = [],
      refundMethod = 'cash',
      actionType = 'refund',
      exchangeItem = null,
      priceDifference = 0,
      notes = ''
    } = req.body;

    if (!saleId) return res.status(400).json({ message: 'Original sale invoice is required' });
    const sale = await Sale.findById(saleId);
    if (!sale) return res.status(404).json({ message: 'Original sale invoice not found' });

    // Filter valid items returning (qty > 0)
    const validItems = items.filter(it => Number(it.quantity) > 0);
    if (!validItems.length) return res.status(400).json({ message: 'Please select at least one item to return' });

    let totalReturnedValue = 0;
    const processedItems = [];

    for (const item of validItems) {
      if (item.type === 'repair' || (item.name && item.name.toLowerCase().startsWith('repair:'))) {
        return res.status(400).json({ message: 'Labor/Repair charges cannot be returned or refunded.' });
      }

      const qty = Number(item.quantity) || 1;
      const unitP = Number(item.unitPrice || 0);
      const lineVal = qty * unitP;
      totalReturnedValue += lineVal;

      const pId = item.phoneUnitId || item.phoneUnit || (mongoose.isValidObjectId(item.id) && item.type === 'phone' ? item.id : null);
      const prId = item.productId || item.product || (mongoose.isValidObjectId(item.id) && item.type !== 'phone' ? item.id : null);

      if (item.restock !== false) {
        if (pId && mongoose.isValidObjectId(pId)) {
          await PhoneUnit.findByIdAndUpdate(pId, { status: 'in_stock' });
          await StockMovement.create({
            phoneUnit: pId,
            type: 'return',
            quantity: 1,
            reason: `POS Return from ${sale.invoiceNo}`,
            user: req.user._id
          });
        } else if (prId && mongoose.isValidObjectId(prId)) {
          await Product.findByIdAndUpdate(prId, { $inc: { quantity: qty } });
          await StockMovement.create({
            product: prId,
            type: 'return',
            quantity: qty,
            reason: `POS Return from ${sale.invoiceNo}`,
            user: req.user._id
          });
        }
      }

      const origLine = sale.items.find(l => 
        (item.saleItemId && String(l._id) === String(item.saleItemId)) ||
        (prId && String(l.product) === String(prId)) ||
        (pId && String(l.phoneUnit) === String(pId)) ||
        (item.name && l.name === item.name)
      );
      const unitCost = Number(origLine?.cost || item.cost || 0);

      processedItems.push({
        saleItemId: mongoose.isValidObjectId(item.saleItemId) ? item.saleItemId : undefined,
        product: mongoose.isValidObjectId(prId) ? prId : undefined,
        phoneUnit: mongoose.isValidObjectId(pId) ? pId : undefined,
        name: item.name,
        quantity: qty,
        unitPrice: unitP,
        cost: unitCost * qty,
        amount: lineVal,
        restock: item.restock !== false,
        reason: item.reason || 'Customer return / exchange',
        imei: item.imei || undefined
      });
    }

    let exPhoneId = null;
    let exProductId = null;
    let exchangeNewItemName = '';
    let exchangeNewItemPrice = 0;
    let exchangeCost = 0;
    let createdExchangeSale = null;

    if (actionType === 'exchange' && exchangeItem) {
      if (exchangeItem.type === 'phone' || exchangeItem.phoneUnitId) {
        const rawPhoneId = exchangeItem.id || exchangeItem.phoneUnitId;
        if (mongoose.isValidObjectId(rawPhoneId)) {
          exPhoneId = rawPhoneId;
          const exPhone = await PhoneUnit.findOneAndUpdate(
            { _id: rawPhoneId, status: 'in_stock' },
            { $set: { status: 'sold' } },
            { new: true }
          );
          if (!exPhone) return res.status(409).json({ message: 'Selected exchange handset is not available in stock' });
          exchangeNewItemName = `${exPhone.brand} ${exPhone.model} (${exPhone.imei1})`;
          exchangeNewItemPrice = Number(exPhone.price || 0);
          exchangeCost = Number(exPhone.cost || 0);
          await StockMovement.create({
            phoneUnit: exPhone._id,
            type: 'sale',
            quantity: -1,
            reason: `POS Exchange replacement for ${sale.invoiceNo}`,
            user: req.user._id
          });
        }
      } else if (exchangeItem.type === 'product' || exchangeItem.productId) {
        const rawProdId = exchangeItem.id || exchangeItem.productId;
        if (mongoose.isValidObjectId(rawProdId)) {
          exProductId = rawProdId;
          const exQty = Number(exchangeItem.quantity || 1);
          const exProd = await Product.findOneAndUpdate(
            { _id: rawProdId, active: true, quantity: { $gte: exQty } },
            { $inc: { quantity: -exQty } },
            { new: true }
          );
          if (!exProd) return res.status(409).json({ message: 'Selected exchange product is out of stock' });
          exchangeNewItemName = `${exProd.name} x${exQty}`;
          exchangeNewItemPrice = Number(exProd.price || 0) * exQty;
          exchangeCost = Number(exProd.cost || 0) * exQty;
          await StockMovement.create({
            product: exProd._id,
            type: 'sale',
            quantity: -exQty,
            reason: `POS Exchange replacement for ${sale.invoiceNo}`,
            user: req.user._id
          });
        }
      }

      // Automatically post a Sale transaction for the new exchange item (e.g. Rs. 350)
      // Paid via exchange credit + cash diff
      if (exchangeNewItemPrice > 0) {
        const exCounterDoc = await Setting.findOneAndUpdate(
          { key: 'invoice_counter' },
          { $inc: { value: 1 } },
          { new: true, upsert: true }
        );
        const exSeqNum = exCounterDoc.value || 1;
        const exchangeInvoiceNo = `EX-${String(exSeqNum).padStart(4, '0')}`;
        createdExchangeSale = await Sale.create({
          invoiceNo: exchangeInvoiceNo,
          customer: mongoose.isValidObjectId(sale.customer) ? sale.customer : undefined,
          customerName: sale.customerName || sale.customer?.name || 'Walk-in Customer',
          customerPhone: sale.customerPhone || sale.customer?.phone || '',
          items: [{
            product: exProductId || undefined,
            phoneUnit: exPhoneId || undefined,
            name: exchangeNewItemName || exchangeItem.name,
            quantity: Number(exchangeItem.quantity || 1),
            unitPrice: exchangeNewItemPrice,
            cost: exchangeCost,
            discount: 0,
            total: exchangeNewItemPrice,
            imei: exchangeItem.imei
          }],
          subtotal: exchangeNewItemPrice,
          discount: 0,
          tax: 0,
          total: exchangeNewItemPrice,
          paid: exchangeNewItemPrice,
          balance: 0,
          paymentMethod: 'exchange',
          payments: [{
            method: 'exchange',
            amount: exchangeNewItemPrice,
            reference: `Exchanged against ${sale.invoiceNo}`
          }],
          status: 'posted',
          notes: `Exchange replacement for original invoice ${sale.invoiceNo}`,
          cashier: req.user._id
        });
      }
    }

    let finalRefundAmount = 0;
    let netDiff = 0;

    if (actionType === 'exchange' && exchangeItem) {
      netDiff = exchangeNewItemPrice - totalReturnedValue;
      finalRefundAmount = netDiff < 0 ? Math.abs(netDiff) : 0;
    } else {
      finalRefundAmount = totalReturnedValue;
    }

    const returnNo = `RET-${Date.now().toString().slice(-6)}`;
    const noteDetails = actionType === 'exchange' && exchangeItem
      ? `Exchange for: ${exchangeNewItemName || exchangeItem.name}. Price Difference: Rs. ${netDiff}. ${notes}`
      : (notes || 'Customer return processed.');

    const savedRecord = await ReturnRecord.create({
      returnNo,
      sale: sale._id,
      customer: mongoose.isValidObjectId(sale.customer) ? sale.customer : undefined,
      customerName: sale.customerName || sale.customer?.name || 'Walk-in Customer',
      customerPhone: sale.customerPhone || sale.customer?.phone || '',
      items: processedItems,
      refundAmount: finalRefundAmount,
      refundMethod,
      status: 'posted',
      actionType,
      exchangeItemDetails: exchangeItem ? {
        name: exchangeNewItemName || exchangeItem.name,
        price: exchangeNewItemPrice || exchangeItem.price,
        quantity: exchangeItem.quantity || 1,
        imei: exchangeItem.imei || '',
        type: exchangeItem.type || 'product'
      } : undefined,
      exchangePhoneUnit: exPhoneId || undefined,
      exchangeProduct: exProductId || undefined,
      priceDifference: netDiff,
      notes: noteDetails,
      createdBy: req.user._id
    });

    if (finalRefundAmount > 0) {
      await Payment.create({
        direction: 'out',
        method: refundMethod || 'cash',
        amount: finalRefundAmount,
        reference: returnNo,
        linkedType: 'return',
        linkedId: savedRecord._id,
        customer: mongoose.isValidObjectId(sale.customer) ? sale.customer : undefined,
        notes: `Refund for return ${returnNo} (Invoice ${sale.invoiceNo})`,
        createdBy: req.user._id
      });
    }

    if (actionType === 'exchange' && netDiff > 0) {
      await Payment.create({
        direction: 'in',
        method: refundMethod || 'cash',
        amount: netDiff,
        reference: returnNo,
        linkedType: 'sale',
        linkedId: sale._id,
        customer: mongoose.isValidObjectId(sale.customer) ? sale.customer : undefined,
        notes: `Exchange difference received for ${returnNo}`,
        createdBy: req.user._id
      });
    }

    // Adjust original sale items, total, and balance
    for (const item of validItems) {
      const line = sale.items.find(l => 
        (item.saleItemId && String(l._id) === String(item.saleItemId)) ||
        (item.product && String(l.product) === String(item.product)) ||
        (item.phoneUnit && String(l.phoneUnit) === String(item.phoneUnit)) ||
        (item.name && l.name === item.name)
      );
      if (line) {
        line.quantity = Math.max(0, (line.quantity || 1) - (Number(item.quantity) || 1));
        line.total = Math.max(0, line.quantity * (line.unitPrice || 0) - (line.discount || 0));
      }
    }
    // Recompute sale totals
    sale.subtotal = sale.items.reduce((s, l) => s + (l.total || 0), 0);
    sale.total = Math.max(0, sale.subtotal - (sale.discount || 0) + (sale.tax || 0));
    // For both refund AND exchange: original sale.paid must reflect only remaining items.
    // Exchange creates a separate EX- invoice for the new item — so original paid reduces fully.
    sale.paid = Math.min(sale.total, Math.max(0, (sale.paid || 0) - totalReturnedValue));
    sale.balance = Math.max(0, sale.total - sale.paid);

    const allZero = sale.items.every(l => (l.quantity || 0) === 0);
    sale.status = allZero ? 'returned' : 'partially_returned';
    await sale.save();

    await AuditLog.create({
      user: req.user._id,
      action: 'return.created',
      entity: 'ReturnRecord',
      entityId: savedRecord._id,
      after: {
        returnNo,
        saleId: sale._id,
        refundAmount: finalRefundAmount,
        netDiff,
        actionType
      }
    });

    res.status(201).json({ item: savedRecord, message: 'Return/Exchange processed successfully.' });
  } catch (err) {
    console.error('Return processing error:', err);
    res.status(err.status || 500).json({ message: err.message || 'Server error while processing return' });
  }
});

export default router;
