import path from 'path';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import express from 'express';
import compression from 'compression';
import { HttpError } from './express';
import cookieParser from 'cookie-parser';
import { appConfig } from './config/env';
import logger from './infrastructure/logger/logger';
import passport from './infrastructure/auth/passport';
import S3Router from './presentation/routes/s3Router';
import authRouter from './presentation/routes/authRouter';
import userRouter from './presentation/routes/userRouter';
import messageRouter from './presentation/routes/messageRouter';
import adminJobRouter from './presentation/routes/adminJobRouter';
import adminChatRouter from './presentation/routes/adminChatRouter';
import adminUsersRouter from './presentation/routes/adminUserRouter';
import adminPaymentRouter from "./presentation/routes/adminPaymentRouter";
import adminPackageRouter from "./presentation/routes/adminPackageRouter";
import adminTestimonialRouter from './presentation/routes/adminTestimonialRouter';
import adminApplicationRouter from './presentation/routes/adminApplicationRouter';
import enquiryRouter from './presentation/routes/enquiryRouter';
import adminEnquiryRouter from './presentation/routes/adminEnquiryRouter';
import adminWhatsappEnquiryRouter from './presentation/routes/adminWhatsappEnquiryRouter';
import adminAccountRouter from './presentation/routes/adminAccountRouter';
import adminCategoryRouter from './presentation/routes/adminCategoryRouter';
import { adminBillRouter } from './presentation/routes/adminBillRouter';
import { adminExpenseRouter } from './presentation/routes/adminExpenseRouter';
import { adminLogRouter } from './presentation/routes/adminLogRouter';
import importedCustomerRouter from './presentation/routes/importedCustomerRouter';
import systemUserRouter from './presentation/routes/systemUserRouter';
import { adminFullStackContactRouter } from './presentation/routes/adminFullStackContactRouter';
import { adminDailyDutyRouter } from './presentation/routes/adminDailyDutyRouter';
import { adminStaffDashboardRouter } from './presentation/routes/adminStaffDashboardRouter';
import { notificationRouter } from './presentation/routes/notificationRouter';
import { adminTodoRouter } from './presentation/routes/adminTodoRouter';
import { adminNoteRouter } from './presentation/routes/adminNoteRouter';

const app = express();


app.use(helmet());

app.use((req, res, next) => {
  res.setHeader(
    "Content-Security-Policy",
    "default-src 'self'; " +
    "script-src 'self'; " +
    "style-src 'self'; " +
    "img-src 'self' data:; " +
    "frame-src 'self' https://maps.app.goo.gl; " +
    "object-src 'none'; " +
    "frame-ancestors 'none';"
  );
  res.setHeader("Referrer-Policy", "origin");
  next();
});

const allowedOrigins = [appConfig.frontendUrl, appConfig.frontendUrl2];
app.use(cors({
  origin: (origin, callback) => {
    if (!origin || allowedOrigins.includes(origin)) {
      callback(null, true);
    } else {
      callback(new Error("Not allowed by CORS"));
    }
  },
  credentials: true,
  allowedHeaders: ['Content-Type', 'Authorization', 'Accept', 'X-Requested-With'],
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'PATCH'],
}));

app.use(compression());
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true }));
const UPLOAD_AUDIO_MIME_BY_EXT: Record<string, string> = {
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.ogg': 'audio/ogg',
  '.oga': 'audio/ogg',
  '.opus': 'audio/ogg',
  '.amr': 'audio/amr',
  '.3gp': 'audio/3gpp',
  '.webm': 'audio/webm',
  '.flac': 'audio/flac',
  '.wma': 'audio/x-ms-wma',
};

app.use(
  '/api/uploads',
  // helmet() defaults to same-origin, which stops the frontend (another origin) from showing
  // uploaded images and playing uploaded audio.
  (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  },
  express.static(path.join(__dirname, '../public/uploads'), {
    setHeaders: (res, filePath) => {
      const ext = path.extname(filePath).toLowerCase();
      // express.static defaults .mp4 to application/mp4, which browsers reject in <audio> under nosniff.
      if (ext === '.mp4') {
        const isAudioAttachment =
          filePath.includes(`${path.sep}fss-attachments${path.sep}`) ||
          filePath.includes(`${path.sep}lead-attachments${path.sep}`);
        res.setHeader('Content-Type', isAudioAttachment ? 'audio/mp4' : 'video/mp4');
      } else if (UPLOAD_AUDIO_MIME_BY_EXT[ext]) {
        res.setHeader('Content-Type', UPLOAD_AUDIO_MIME_BY_EXT[ext]);
      }
    },
  })
);
app.use(cookieParser());
app.use(passport.initialize());

if (appConfig.nodeEnv === 'development') {
  app.use(morgan(':method :url :status :response-time ms - :res[content-length]'));
} else {
   app.use(morgan('combined', {
    stream: {
      write: (message) => logger.info(message.trim()),
    },
  }));
}


app.use('/api/s3', S3Router);
app.use('/api/auth', authRouter);
app.use('/api/user', userRouter);
app.use('/api/message', messageRouter);
app.use('/api/admin/jobs', adminJobRouter);
app.use('/api/admin/chat', adminChatRouter);
app.use('/api/admin/users', adminUsersRouter);
app.use('/api/admin/testimonials', adminTestimonialRouter);
app.use('/api/admin/packages', adminPackageRouter);
app.use('/api/admin/payments', adminPaymentRouter);
app.use('/api/admin/applications', adminApplicationRouter);
app.use('/api/enquiry', enquiryRouter);
app.use('/api/admin/enquiries', adminEnquiryRouter);
app.use('/api/admin/whatsapp-enquiries', adminWhatsappEnquiryRouter);
app.use('/api/admin/accounts', adminAccountRouter);
app.use('/api/admin/categories', adminCategoryRouter);
app.use('/api/admin/bills', adminBillRouter);
app.use('/api/admin/expenses', adminExpenseRouter);
app.use('/api/admin/logs', adminLogRouter);
app.use('/api/admin/system-users', systemUserRouter);
app.use('/api/imported-customers', importedCustomerRouter);
app.use('/api/admin/full-stack-contacts', adminFullStackContactRouter);
app.use('/api/admin/daily-duties', adminDailyDutyRouter);
app.use('/api/admin/staff-dashboard', adminStaffDashboardRouter);
app.use('/api/admin/notifications', notificationRouter);
app.use('/api/admin/todos', adminTodoRouter);
app.use('/api/admin/notes', adminNoteRouter);

app.get('/api/health', (req, res) => {
  res.status(200).json({
    status: 'ok',
    environment: appConfig.nodeEnv,
    timestamp: new Date().toISOString()
  });
});
// test
// touching file to restart server
app.use(
  (err: HttpError, req: express.Request, res: express.Response, next: express.NextFunction) => {
    logger.error(`${err.message} - ${req.method} ${req.originalUrl} - ${err.stack}`);
    res.status(err.status || 500).json({ message: err.message || 'Internal Server Error' });
  }
);

export default app;
