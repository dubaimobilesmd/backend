import {Router} from 'express'; import bcrypt from 'bcryptjs'; import jwt from 'jsonwebtoken'; import {User} from '../models/index.js'; import {protect} from '../middleware/auth.js';
const router=Router(); const tokenFor=id=>jwt.sign({id},process.env.JWT_SECRET,{expiresIn:process.env.JWT_EXPIRES_IN||'7d'});
router.post('/register',async(req,res,next)=>{try{const count=await User.countDocuments();if(count>0&&!req.user)return res.status(403).json({message:'Registration is closed. Ask an admin to create staff accounts.'});const {name,email,password,role}=req.body;if(!name||!email||!password||password.length<8)return res.status(400).json({message:'Name, email and password (8+ characters) are required'});const user=await User.create({name,email,passwordHash:await bcrypt.hash(password,12),role:count===0?'admin':(role||'cashier'),permissions:count===0?['*']:[]});res.status(201).json({token:tokenFor(user.id),user:{id:user.id,name:user.name,email:user.email,role:user.role}});}catch(e){next(e)}});
router.post('/login',async(req,res,next)=>{try{const user=await User.findOne({email:req.body.email?.toLowerCase()});if(!user||!user.active||!await bcrypt.compare(req.body.password||'',user.passwordHash))return res.status(401).json({message:'Email or password is incorrect'});user.lastLoginAt=new Date();await user.save();res.json({token:tokenFor(user.id),user:{id:user.id,name:user.name,email:user.email,role:user.role,permissions:user.permissions}});}catch(e){next(e)}});
router.get('/me',protect,(req,res)=>res.json({user:req.user}));

// Update Admin Profile (Email, Name, Password) from Settings
router.put('/update-profile',protect,async(req,res,next)=>{
  try{
    const user=await User.findById(req.user._id);
    if(!user)return res.status(404).json({message:'User not found'});

    const {name,email,currentPassword,newPassword}=req.body;
    if(email&&email!==user.email){
      const existing=await User.findOne({email:email.toLowerCase(),_id:{$ne:user._id}});
      if(existing)return res.status(400).json({message:'Email already in use'});
      user.email=email.toLowerCase();
    }
    if(name) user.name=name;

    if(newPassword){
      if(!currentPassword)return res.status(400).json({message:'Current password is required to set a new password'});
      const matches=await bcrypt.compare(currentPassword,user.passwordHash);
      if(!matches)return res.status(400).json({message:'Current password does not match'});
      if(newPassword.length<8)return res.status(400).json({message:'New password must be at least 8 characters'});
      user.passwordHash=await bcrypt.hash(newPassword,12);
    }

    await user.save();
    res.json({
      message:'Profile updated successfully',
      user:{id:user.id,name:user.name,email:user.email,role:user.role}
    });
  }catch(e){next(e)}
});

// Factory Reset: Delete all business data but keep admin user
router.post('/factory-reset',protect,async(req,res,next)=>{
  try{
    if(req.user.role!=='admin') return res.status(403).json({message:'Only Admin can perform factory reset'});
    const {password}=req.body;
    if(!password)return res.status(400).json({message:'Admin password is required to authorize full data deletion'});
    const adminUser=await User.findById(req.user._id);
    const valid=await bcrypt.compare(password,adminUser.passwordHash);
    if(!valid)return res.status(401).json({message:'Incorrect admin password'});

    // Import models to delete data
    const {Product,PhoneUnit,Customer,Supplier,Sale,Purchase,Payment,Expense,StockMovement,AuditLog,RepairJob,UsedPhoneAcquisition,ReturnRecord,LedgerEntry,Account,CashSession,WarrantyClaim,Notification,InstallmentPlan,Setting,UkAccount}=await import('../models/index.js');

    await Promise.all([
      Product.deleteMany({}),
      PhoneUnit.deleteMany({}),
      Customer.deleteMany({}),
      Supplier.deleteMany({}),
      Sale.deleteMany({}),
      Purchase.deleteMany({}),
      Payment.deleteMany({}),
      Expense.deleteMany({}),
      StockMovement.deleteMany({}),
      AuditLog.deleteMany({}),
      RepairJob.deleteMany({}),
      UsedPhoneAcquisition.deleteMany({}),
      ReturnRecord.deleteMany({}),
      LedgerEntry.deleteMany({}),
      Account.deleteMany({}),
      CashSession.deleteMany({}),
      WarrantyClaim.deleteMany({}),
      Notification.deleteMany({}),
      InstallmentPlan.deleteMany({}),
      UkAccount.deleteMany({}),
      Setting.deleteMany({ key: 'invoice_counter' })
    ]);

    // Keep admin, delete non-admin staff
    await User.deleteMany({_id:{$ne:adminUser._id}});

    res.json({message:'Software completely reset. All business records, sales, stock, and staff deleted successfully.'});
  }catch(e){next(e)}
});

export default router;
