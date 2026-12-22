const express = require('express');
const authRoutes = require('./routes/auth');
const blogRoutes = require('./routes/blog');
const commentsRoutes = require('./routes/comments');
const reportsRoutes = require('./routes/reports');
const subscriptionsRoutes = require('./routes/subscriptions');
const financeRoutes = require('./routes/finance');
const systemRoutes = require('./routes/system');
const notificationsRoutes = require('./routes/notifications');
const datasetsRoutes = require('./routes/datasets');
const analyticsRoutes = require('./routes/analytics');
const auditRoutes = require('./routes/audit');
const taxRoutes = require('./routes/tax');

const router = express.Router();

router.use((req, res, next) => {
  res.setHeader('X-API-Version', 'v1');
  return next();
});

router.get('/', (_req, res) => {
  res.status(200).json({
    success: true,
    data: {
      version: 'v1',
      status: 'active',
      domains: ['auth', 'blog', 'comments', 'reports', 'subscriptions', 'finance', 'system', 'notifications', 'datasets', 'analytics', 'audit', 'tax'],
      openapi: '/api/v1/system/openapi',
    },
  });
});

router.use('/auth', authRoutes);
router.use('/blog', blogRoutes);
router.use('/comments', commentsRoutes);
router.use('/reports', reportsRoutes);
router.use('/subscriptions', subscriptionsRoutes);
router.use('/finance', financeRoutes);
router.use('/system', systemRoutes);
router.use('/notifications', notificationsRoutes);
router.use('/datasets', datasetsRoutes);
router.use('/analytics', analyticsRoutes);
router.use('/audit', auditRoutes);
router.use('/tax', taxRoutes);

module.exports = router;
