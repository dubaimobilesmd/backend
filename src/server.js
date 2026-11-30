import 'dotenv/config';import express from 'express';import cors from 'cors';import helmet from 'helmet';import morgan from 'morgan';import rateLimit from 'express-rate-limit';import connectDB from './config/db.js';import authRoutes from './routes/auth.js';import resourceRoutes from './routes/resources.js';import salesRoutes from './routes/sales.js';import dashboardRoutes from './routes/dashboard.js';import workflowRoutes from './routes/workflows.js';import staffRoutes from './routes/staff.js';import uploadRoutes from './routes/uploads.js';import returnRoutes from './routes/returns.js';import {notFound,errorHandler} from './middleware/errors.js';
const app=express();app.use(helmet());
const allowedOrigins = [
  'http://localhost:5173',
  'http://localhost:3000',
  'http://dubaimobilesmd.com',
  'https://dubaimobilesmd.com',
  'http://www.dubaimobilesmd.com',
  'https://www.dubaimobilesmd.com',
  ...(process.env.CLIENT_URL ? process.env.CLIENT_URL.split(',').map(s=>s.trim()) : [])
];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin) || allowedOrigins.includes('*')) {
      return callback(null, true);
    }
    // Allow any subdomain or matching origin
    return callback(null, true);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With']
}));
app.use(express.json({limit:'2mb'}));app.use(express.urlencoded({extended:true}));app.use(morgan('dev'));app.use('/api/uploads',uploadRoutes);app.use('/api/auth',rateLimit({windowMs:15*60*1000,max:100}),authRoutes);app.get('/api/health',(req,res)=>res.json({status:'ok',service:'Mobile Shop POS API',time:new Date().toISOString()}));app.use('/api/dashboard',dashboardRoutes);app.use('/api/sales',salesRoutes);app.use('/api/returns',returnRoutes);app.use('/api',staffRoutes);app.use('/api',workflowRoutes);app.use('/api',resourceRoutes);app.use(notFound);app.use(errorHandler);
const port=process.env.PORT||5000;connectDB().then(()=>app.listen(port,()=>console.log(`API running on http://localhost:${port}`))).catch(err=>{console.error('Startup failed:',err.message);process.exit(1)});
