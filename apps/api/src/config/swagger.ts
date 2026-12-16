import type { JsonObject } from 'swagger-ui-express';

export const openApiSpec: JsonObject = {
  openapi: '3.0.3',
  info: {
    title: 'TransitPulse — Real-Time Transit Intelligence Platform API',
    version: '1.0.0',
    description:
      'Simulated GPS bus tracking, PostGIS corridor deviation & overspeed alerting, and atomic H3 hex-bin density heatmap API for synthetic Ahmedabad routes.',
  },
  servers: [{ url: '/api/v1', description: 'API v1' }],
  components: {
    securitySchemes: {
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
      },
      DeviceId: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Device-Id',
      },
      DeviceKey: {
        type: 'apiKey',
        in: 'header',
        name: 'X-Device-Key',
      },
    },
    schemas: {
      TelemetryIngest: {
        type: 'object',
        required: ['recordedAt', 'seq', 'latitude', 'longitude', 'speedKmh', 'heading'],
        properties: {
          recordedAt: { type: 'string', format: 'date-time' },
          seq: { type: 'integer', minimum: 0 },
          latitude: { type: 'number', minimum: -90, maximum: 90, example: 23.0278 },
          longitude: { type: 'number', minimum: -180, maximum: 180, example: 72.5068 },
          speedKmh: { type: 'number', minimum: 0, maximum: 180, example: 42.5 },
          heading: { type: 'number', minimum: 0, maximum: 360, example: 145 },
          accuracyMeters: { type: 'number', example: 5.0 },
          ignition: { type: 'boolean', example: true },
        },
      },
      LoginRequest: {
        type: 'object',
        required: ['email', 'password'],
        properties: {
          email: { type: 'string', format: 'email', example: 'admin@transitpulse.local' },
          password: { type: 'string', format: 'password' },
        },
      },
    },
  },
  paths: {
    '/health': {
      get: {
        summary: 'Liveness probe',
        tags: ['Health'],
        responses: { '200': { description: 'OK' } },
      },
    },
    '/health/ready': {
      get: {
        summary: 'Readiness probe (PostgreSQL + PostGIS + Redis)',
        tags: ['Health'],
        responses: {
          '200': { description: 'Ready' },
          '503': { description: 'Dependency unavailable' },
        },
      },
    },
    '/auth/login': {
      post: {
        summary: 'Authenticate user, obtain JWT access token, and set httpOnly refresh cookie',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/LoginRequest' } },
          },
        },
        responses: {
          '200': {
            description: 'Authenticated (refresh token set in httpOnly tp_refresh_token cookie)',
          },
          '401': { description: 'Invalid credentials' },
        },
      },
    },
    '/auth/refresh': {
      post: {
        summary:
          'Rotate httpOnly refresh cookie (or non-browser body refreshToken) and issue new access JWT',
        tags: ['Auth'],
        responses: {
          '200': { description: 'Rotated (new httpOnly tp_refresh_token cookie set)' },
          '401': { description: 'Invalid or reused token' },
        },
      },
    },
    '/auth/logout': {
      post: {
        summary: 'Logout and revoke refresh token family',
        tags: ['Auth'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Logged out' } },
      },
    },
    '/auth/me': {
      get: {
        summary: 'Current authenticated user profile',
        tags: ['Auth'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Profile' } },
      },
    },
    '/telemetry/ingest': {
      post: {
        summary: 'Ingest GPS telemetry frame from an authenticated device',
        tags: ['Ingestion'],
        security: [{ DeviceId: [], DeviceKey: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': { schema: { $ref: '#/components/schemas/TelemetryIngest' } },
          },
        },
        responses: {
          '200': { description: 'Processed or duplicate_ignored' },
          '202': { description: 'Out-of-order frame archived without regressing live state' },
          '400': { description: 'Validation error' },
          '401': { description: 'Invalid device credentials' },
        },
      },
    },
    '/tracking/overview': {
      get: {
        summary: 'Fleet operational KPIs and per-route health summary',
        tags: ['Tracking'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Overview summary' } },
      },
    },
    '/tracking/live': {
      get: {
        summary: 'Live Redis snapshot of all buses',
        tags: ['Tracking'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Live fleet positions' } },
      },
    },
    '/tracking/buses/{busId}': {
      get: {
        summary: 'Detailed telemetry, active trip, and recent alerts for a single bus',
        tags: ['Tracking'],
        security: [{ BearerAuth: [] }],
        parameters: [
          { name: 'busId', in: 'path', required: true, schema: { type: 'string', format: 'uuid' } },
        ],
        responses: { '200': { description: 'Bus detail' }, '404': { description: 'Not found' } },
      },
    },
    '/heatmap/live': {
      get: {
        summary: 'Live H3 Resolution 8 bus density heatmap with GeoJSON boundaries',
        tags: ['Heatmap'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'H3 density cells' } },
      },
    },
    '/heatmap/reconcile': {
      post: {
        summary: 'Reconcile Redis H3 counters against active online buses (ADMIN)',
        tags: ['Heatmap'],
        security: [{ BearerAuth: [] }],
        responses: {
          '200': { description: 'Reconciliation report' },
          '403': { description: 'Forbidden' },
        },
      },
    },
    '/buses': {
      get: {
        summary: 'List fleet buses',
        tags: ['Fleet'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Fleet list' } },
      },
      post: {
        summary: 'Create bus (ADMIN/OPERATOR)',
        tags: ['Fleet'],
        security: [{ BearerAuth: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/buses/{id}': {
      get: {
        summary: 'Get bus',
        tags: ['Fleet'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Bus' } },
      },
      patch: {
        summary: 'Update bus (ADMIN/OPERATOR)',
        tags: ['Fleet'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Updated' } },
      },
      delete: {
        summary: 'Retire bus (ADMIN)',
        tags: ['Fleet'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Retired' } },
      },
    },
    '/devices': {
      get: {
        summary: 'List GPS devices',
        tags: ['Devices'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Device list' } },
      },
      post: {
        summary: 'Provision GPS device (ADMIN)',
        tags: ['Devices'],
        security: [{ BearerAuth: [] }],
        responses: { '201': { description: 'Provisioned with one-time API key' } },
      },
    },
    '/devices/{id}/rotate-key': {
      post: {
        summary: 'Rotate device API key (ADMIN)',
        tags: ['Devices'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Rotated with one-time API key' } },
      },
    },
    '/routes': {
      get: {
        summary: 'List routes with GeoJSON and ordered stops',
        tags: ['Routes'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Routes' } },
      },
      post: {
        summary: 'Create synthetic route (ADMIN)',
        tags: ['Routes'],
        security: [{ BearerAuth: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/trips': {
      get: {
        summary: 'List trips',
        tags: ['Trips'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Trips' } },
      },
      post: {
        summary: 'Start trip (ADMIN/OPERATOR)',
        tags: ['Trips'],
        security: [{ BearerAuth: [] }],
        responses: { '201': { description: 'Created' } },
      },
    },
    '/trips/{id}/telemetry': {
      get: {
        summary: 'Trip GPS breadcrumb trajectory',
        tags: ['Trips'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Trajectory & planned geometry' } },
      },
    },
    '/alerts': {
      get: {
        summary: 'List overspeed & route deviation alerts',
        tags: ['Alerts'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Alerts' } },
      },
    },
    '/alerts/{id}/acknowledge': {
      patch: {
        summary: 'Acknowledge alert (ADMIN/OPERATOR)',
        tags: ['Alerts'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Acknowledged' } },
      },
    },
    '/alerts/{id}/resolve': {
      patch: {
        summary: 'Resolve alert (ADMIN/OPERATOR)',
        tags: ['Alerts'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Resolved' } },
      },
    },
    '/audit-logs': {
      get: {
        summary: 'Query immutable audit trail (ADMIN only)',
        tags: ['Audit'],
        security: [{ BearerAuth: [] }],
        responses: { '200': { description: 'Audit logs' }, '403': { description: 'Forbidden' } },
      },
    },
  },
};
