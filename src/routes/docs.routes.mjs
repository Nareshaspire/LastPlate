import { Router } from 'express';

const errorResponse = {
  description: 'Error response',
  content: {
    'application/json': {
      schema: { $ref: '#/components/schemas/ErrorResponse' }
    }
  }
};

const idParam = {
  name: 'id',
  in: 'path',
  required: true,
  schema: { type: 'integer', minimum: 1 }
};

const authSecurity = [{ sessionCookie: [] }, { bearerApiKey: [] }, { headerApiKey: [] }];

const openApiSpec = {
  openapi: '3.1.0',
  info: {
    title: 'LastPlate Enterprise API',
    version: '2.0.0',
    description: 'Multi-tenant surplus food marketplace API with RBAC, store management, transactional order reservations, signed checkout capture tokens, idempotency, encrypted HMAC webhooks, audit logs, and observability.'
  },
  servers: [{ url: '/api' }],
  components: {
    securitySchemes: {
      sessionCookie: { type: 'apiKey', in: 'cookie', name: 'connect.sid' },
      bearerApiKey: { type: 'http', scheme: 'bearer', bearerFormat: 'lp_live_...' },
      headerApiKey: { type: 'apiKey', in: 'header', name: 'X-API-Key' }
    },
    schemas: {
      ErrorResponse: {
        type: 'object',
        required: ['error', 'code'],
        properties: {
          error: { type: 'string' },
          code: { type: 'string' },
          details: { type: 'array', items: { type: 'object' } },
          requestId: { type: 'string' }
        }
      },
      Listing: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          title: { type: 'string' },
          description: { type: 'string' },
          shop: { type: 'string' },
          storeName: { type: 'string' },
          organizationId: { type: ['integer', 'null'] },
          storeId: { type: ['integer', 'null'] },
          category: { type: 'string' },
          quantity: { type: 'integer' },
          originalValue: { type: 'number' },
          price: { type: 'number' },
          discountPercent: { type: 'integer' },
          pickupBy: { type: 'string' },
          address: { type: 'string' },
          dietary: { type: 'array', items: { type: 'string' } },
          tags: { type: 'array', items: { type: 'string' } },
          ingredients: { type: 'string' },
          status: { type: 'string', enum: ['active', 'inactive'] }
        }
      },
      Order: {
        type: 'object',
        properties: {
          id: { type: 'integer' },
          listingId: { type: 'integer' },
          title: { type: ['string', 'null'] },
          organizationId: { type: ['integer', 'null'] },
          storeId: { type: ['integer', 'null'] },
          buyerName: { type: 'string' },
          quantity: { type: 'integer' },
          total: { type: 'number' },
          status: { type: 'string', enum: ['created', 'reserved', 'paid', 'ready', 'picked_up', 'cancelled', 'expired'] },
          pickupCode: { type: 'string' },
          paypalOrderId: { type: ['string', 'null'] }
        }
      }
    }
  },
  paths: {
    '/config': {
      get: {
        summary: 'Public runtime configuration',
        tags: ['Public'],
        responses: {
          200: {
            description: 'Public configuration',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    paypalConfigured: { type: 'boolean' },
                    paypalClientId: { type: 'string' },
                    currency: { type: 'string' },
                    aiConfigured: { type: 'boolean' },
                    environment: { type: 'string' },
                    mapTileUrl: { type: 'string' },
                    mapTileAttribution: { type: 'string' }
                  }
                }
              }
            }
          }
        }
      }
    },
    '/health': {
      get: { summary: 'Basic health check', tags: ['Observability'], responses: { 200: { description: 'Healthy' } } }
    },
    '/health/live': {
      get: { summary: 'Liveness probe', tags: ['Observability'], responses: { 200: { description: 'Live' } } }
    },
    '/health/ready': {
      get: {
        summary: 'Database readiness & schema version probe',
        tags: ['Observability'],
        responses: { 200: { description: 'Ready' }, 503: { description: 'Database unavailable' } }
      }
    },
    '/metrics': {
      get: {
        summary: 'Prometheus or JSON service metrics (requires platform_admin)',
        tags: ['Observability'],
        security: [{ sessionCookie: [] }],
        parameters: [{ name: 'format', in: 'query', schema: { type: 'string', enum: ['prometheus', 'json'] } }],
        responses: { 200: { description: 'Metrics snapshot' }, 401: errorResponse, 403: errorResponse }
      }
    },
    '/auth/signup': {
      post: {
        summary: 'Register merchant account + default organization & store (regenerates session)',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['name', 'email', 'password'],
                properties: {
                  name: { type: 'string', minLength: 2, maxLength: 120 },
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8, maxLength: 100 },
                  address: { type: 'string', maxLength: 200 },
                  postalCode: { type: 'string', maxLength: 16 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Account created' }, 400: errorResponse, 409: errorResponse }
      }
    },
    '/auth/login': {
      post: {
        summary: 'Sign in with brute-force lockout protection (regenerates session)',
        tags: ['Auth'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['email', 'password'],
                properties: {
                  email: { type: 'string', format: 'email' },
                  password: { type: 'string', minLength: 8, maxLength: 100 }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Signed in' }, 401: errorResponse, 423: errorResponse }
      }
    },
    '/auth/logout': {
      post: {
        summary: 'Destroy session and clear connect.sid cookie',
        tags: ['Auth'],
        responses: { 200: { description: 'Signed out' } }
      }
    },
    '/auth/me': {
      get: {
        summary: 'Current user, active organization, memberships, and RBAC permissions',
        tags: ['Auth'],
        security: authSecurity,
        responses: { 200: { description: 'Session context' }, 401: errorResponse }
      }
    },
    '/auth/switch-org': {
      post: {
        summary: 'Switch active organization for current session',
        tags: ['Auth'],
        security: [{ sessionCookie: [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['organizationId'],
                properties: { organizationId: { type: 'integer', minimum: 1 } }
              }
            }
          }
        },
        responses: { 200: { description: 'Active organization updated' }, 401: errorResponse, 403: errorResponse }
      }
    },
    '/listings': {
      get: {
        summary: 'List active surplus bundles',
        tags: ['Marketplace'],
        parameters: [
          { name: 'category', in: 'query', schema: { type: 'string' } },
          { name: 'dietary', in: 'query', schema: { type: 'string' } },
          { name: 'q', in: 'query', schema: { type: 'string' } },
          { name: 'orgId', in: 'query', schema: { type: 'integer' } },
          { name: 'storeId', in: 'query', schema: { type: 'integer' } }
        ],
        responses: {
          200: {
            description: 'Active listings',
            content: { 'application/json': { schema: { type: 'array', items: { $ref: '#/components/schemas/Listing' } } } }
          }
        }
      },
      post: {
        summary: 'Create a surplus bundle (requires listings:write)',
        tags: ['Merchant'],
        security: authSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['title', 'description', 'price', 'quantity', 'address'],
                properties: {
                  title: { type: 'string', minLength: 2, maxLength: 100 },
                  description: { type: 'string', minLength: 10, maxLength: 500 },
                  category: { type: 'string', maxLength: 40 },
                  price: { type: 'number', minimum: 0.5, maximum: 500 },
                  originalValue: { type: 'number', minimum: 0, maximum: 500 },
                  quantity: { type: 'integer', minimum: 1, maximum: 100 },
                  pickupBy: { type: 'string', maxLength: 60 },
                  address: { type: 'string', maxLength: 200 },
                  storeId: { type: 'integer', minimum: 1 },
                  ingredients: { type: 'string', maxLength: 250 },
                  tags: { type: 'array', items: { type: 'string' }, maxItems: 4 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Listing created' }, 400: errorResponse, 401: errorResponse, 403: errorResponse }
      }
    },
    '/listings/{id}': {
      get: {
        summary: 'Get listing details',
        tags: ['Marketplace'],
        parameters: [idParam],
        responses: { 200: { description: 'Listing detail' }, 404: errorResponse }
      },
      patch: {
        summary: 'Update a listing (requires listings:write)',
        tags: ['Merchant'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'Listing updated' }, 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse }
      },
      delete: {
        summary: 'Soft-delete a listing (requires listings:write)',
        tags: ['Merchant'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'Listing marked inactive' }, 401: errorResponse, 403: errorResponse, 404: errorResponse }
      }
    },
    '/listings/{id}/repost': {
      post: {
        summary: 'Clone an existing org listing into a fresh active bundle (requires listings:write)',
        tags: ['Merchant'],
        security: authSecurity,
        parameters: [idParam],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  price: { type: 'number', minimum: 0.5, maximum: 500 },
                  originalValue: { type: 'number', minimum: 0, maximum: 500 },
                  quantity: { type: 'integer', minimum: 1, maximum: 100 },
                  pickupBy: { type: 'string', minLength: 3, maxLength: 60 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Reposted active listing' }, 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse }
      }
    },
    '/seller/listings': {
      get: {
        summary: 'List organization/store-scoped listings (requires listings:read)',
        tags: ['Merchant'],
        security: authSecurity,
        responses: { 200: { description: 'Merchant listings' }, 401: errorResponse, 403: errorResponse }
      }
    },
    '/orders/{id}/rating': {
      post: {
        summary: 'Submit a single verified thumbs-up (1) or thumbs-down (-1) rating for a completed picked_up order',
        tags: ['Checkout'],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['rating'],
                properties: {
                  rating: { type: 'integer', enum: [1, -1] },
                  comment: { type: 'string', maxLength: 240 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Rating recorded' }, 400: errorResponse, 401: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse }
      }
    },
    '/orders/mine': {
      get: {
        summary: 'List server-persisted pickup orders for the caller X-Client-Id',
        tags: ['Checkout'],
        parameters: [{ name: 'X-Client-Id', in: 'header', required: true, schema: { type: 'string', minLength: 12, maxLength: 128 } }],
        responses: { 200: { description: 'Buyer order history' }, 400: errorResponse }
      }
    },
    '/orders/{id}': {
      get: {
        summary: 'Fetch a single order (authorized for owning guest X-Client-Id or tenant org orders:read)',
        tags: ['Checkout'],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } },
          { name: 'X-Client-Id', in: 'header', required: false, schema: { type: 'string', minLength: 12, maxLength: 128 } }
        ],
        responses: { 200: { description: 'Order detail' }, 401: errorResponse, 403: errorResponse, 404: errorResponse }
      }
    },
    '/orders': {
      post: {
        summary: 'Create a direct reservation order (supports Idempotency-Key)',
        tags: ['Checkout'],
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 128 } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['listingId', 'quantity'],
                properties: {
                  listingId: { type: 'integer', minimum: 1 },
                  quantity: { type: 'integer', minimum: 1, maximum: 10 },
                  buyerName: { type: 'string', maxLength: 80 }
                }
              }
            }
          }
        },
        responses: { 201: { description: 'Order reserved' }, 400: errorResponse, 404: errorResponse, 409: errorResponse }
      }
    },
    '/orders/create': {
      post: {
        summary: 'Reserve inventory and initiate demo or PayPal checkout (returns signed checkoutToken; supports Idempotency-Key)',
        tags: ['Checkout'],
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 128 } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['listingId', 'quantity'],
                properties: {
                  listingId: { type: 'integer', minimum: 1 },
                  quantity: { type: 'integer', minimum: 1, maximum: 10 },
                  buyerName: { type: 'string', maxLength: 80 }
                }
              }
            }
          }
        },
        responses: {
          200: {
            description: 'Checkout initialized',
            content: {
              'application/json': {
                schema: {
                  type: 'object',
                  properties: {
                    id: { type: 'string' },
                    demo: { type: 'boolean' },
                    pickupCode: { type: 'string' },
                    checkoutToken: { type: 'string' },
                    order: { $ref: '#/components/schemas/Order' }
                  }
                }
              }
            }
          },
          400: errorResponse,
          409: errorResponse,
          502: errorResponse
        }
      }
    },
    '/orders/capture': {
      post: {
        summary: 'Capture PayPal payment or finalize demo reservation (requires signed checkoutToken; supports Idempotency-Key)',
        tags: ['Checkout'],
        parameters: [{ name: 'Idempotency-Key', in: 'header', schema: { type: 'string', maxLength: 128 } }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['checkoutToken'],
                properties: {
                  orderId: { oneOf: [{ type: 'string' }, { type: 'integer' }] },
                  checkoutToken: { type: 'string', minLength: 1 }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Order captured' }, 400: errorResponse, 403: errorResponse, 409: errorResponse, 502: errorResponse }
      }
    },
    '/payments/webhook': {
      post: {
        summary: 'Reconcile PayPal PAYMENT.CAPTURE.COMPLETED events (verifies PayPal webhook signature)',
        tags: ['Checkout'],
        responses: { 200: { description: 'Webhook processed or ignored' }, 401: errorResponse, 409: errorResponse, 503: errorResponse }
      }
    },
    '/seller/orders': {
      get: {
        summary: 'List organization/store-scoped orders (requires orders:read)',
        tags: ['Merchant'],
        security: authSecurity,
        parameters: [
          { name: 'status', in: 'query', schema: { type: 'string', enum: ['created', 'capturing', 'reserved', 'paid', 'refund_pending', 'ready', 'manual_review', 'picked_up', 'cancelled', 'expired'] } },
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 100 } },
          { name: 'offset', in: 'query', schema: { type: 'integer', minimum: 0 } }
        ],
        responses: { 200: { description: 'Merchant orders' }, 400: errorResponse, 401: errorResponse, 403: errorResponse }
      }
    },
    '/orders/{id}/status': {
      patch: {
        summary: 'Transition order state (requires orders:manage)',
        tags: ['Merchant'],
        security: authSecurity,
        parameters: [idParam],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['status'],
                properties: { status: { type: 'string', enum: ['ready', 'picked_up', 'cancelled'] } }
              }
            }
          }
        },
        responses: { 200: { description: 'Order updated' }, 400: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse }
      }
    },
    '/seller/orders/verify': {
      post: {
        summary: 'Verify buyer pickup code at counter (requires orders:verify)',
        tags: ['Merchant'],
        security: authSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['pickupCode'],
                properties: { pickupCode: { type: 'string' } }
              }
            }
          }
        },
        responses: { 200: { description: 'Pickup verified' }, 400: errorResponse, 403: errorResponse, 404: errorResponse, 409: errorResponse }
      }
    },
    '/ai/config': {
      get: {
        summary: 'Check whether live AI provider is configured',
        tags: ['AI'],
        responses: { 200: { description: 'AI config flag' } }
      }
    },
    '/ai/draft': {
      post: {
        summary: 'Generate structured seller bundle copy (requires listings:write)',
        tags: ['AI'],
        security: authSecurity,
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['shop', 'items'],
                properties: {
                  shop: { type: 'string', maxLength: 100 },
                  items: { type: 'string', maxLength: 2000 },
                  category: { type: 'string', maxLength: 60 },
                  originalValue: { type: 'number', minimum: 0, maximum: 500 },
                  notes: { type: 'string', maxLength: 1000 },
                  ingredients: { type: 'string', maxLength: 1000 }
                }
              }
            }
          }
        },
        responses: { 200: { description: 'Draft listing copy' }, 400: errorResponse, 401: errorResponse, 403: errorResponse }
      }
    },
    '/ai/recommend': {
      post: {
        summary: 'Natural-language surplus bundle matching',
        tags: ['AI'],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['query'],
                properties: { query: { type: 'string', minLength: 1, maxLength: 500 } }
              }
            }
          }
        },
        responses: { 200: { description: 'Matched bundles' }, 400: errorResponse }
      }
    },
    '/alerts': {
      get: {
        summary: 'List persisted drop-alert shop subscriptions for X-Client-Id',
        tags: ['Marketplace'],
        parameters: [{ name: 'X-Client-Id', in: 'header', required: true, schema: { type: 'string', minLength: 12, maxLength: 128 } }],
        responses: { 200: { description: 'Subscribed shops' }, 400: errorResponse }
      },
      post: {
        summary: 'Subscribe X-Client-Id to drop alerts for a shop',
        tags: ['Marketplace'],
        parameters: [{ name: 'X-Client-Id', in: 'header', required: true, schema: { type: 'string', minLength: 12, maxLength: 128 } }],
        responses: { 201: { description: 'Subscription saved' }, 400: errorResponse }
      },
      delete: {
        summary: 'Remove a shop drop-alert subscription for X-Client-Id',
        tags: ['Marketplace'],
        parameters: [{ name: 'X-Client-Id', in: 'header', required: true, schema: { type: 'string', minLength: 12, maxLength: 128 } }],
        responses: { 200: { description: 'Subscription removed' }, 400: errorResponse }
      }
    },
    '/org': {
      get: {
        summary: 'Organization summary, stores, and permissions',
        tags: ['Organization'],
        security: authSecurity,
        responses: { 200: { description: 'Organization summary' }, 401: errorResponse, 403: errorResponse }
      }
    },
    '/org/stores': {
      get: {
        summary: 'List organization stores',
        tags: ['Organization'],
        security: authSecurity,
        responses: { 200: { description: 'Stores list' }, 401: errorResponse, 403: errorResponse }
      },
      post: {
        summary: 'Create store location (requires stores:manage)',
        tags: ['Organization'],
        security: authSecurity,
        responses: { 201: { description: 'Store created' }, 400: errorResponse, 403: errorResponse }
      }
    },
    '/org/stores/{id}': {
      patch: {
        summary: 'Update store location (requires stores:manage)',
        tags: ['Organization'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'Store updated' }, 400: errorResponse, 403: errorResponse, 404: errorResponse }
      }
    },
    '/org/members': {
      get: {
        summary: 'List staff members & roles (requires members:manage)',
        tags: ['RBAC'],
        security: authSecurity,
        responses: { 200: { description: 'Members list' }, 403: errorResponse }
      },
      post: {
        summary: 'Add staff member with role & optional store scope',
        tags: ['RBAC'],
        security: authSecurity,
        responses: { 201: { description: 'Member added' }, 400: errorResponse, 403: errorResponse, 409: errorResponse }
      }
    },
    '/org/members/{id}': {
      patch: {
        summary: 'Update member role, store scope, or status (blocks demoting/disabling last owner)',
        tags: ['RBAC'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'Member updated' }, 403: errorResponse, 404: errorResponse, 409: errorResponse }
      },
      delete: {
        summary: 'Remove member (blocks removing last active owner)',
        tags: ['RBAC'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'Member removed' }, 403: errorResponse, 404: errorResponse, 409: errorResponse }
      }
    },
    '/org/analytics': {
      get: {
        summary: 'SQL-backed revenue, meals rescued, CO2, and per-store breakdown',
        tags: ['Analytics'],
        security: authSecurity,
        responses: { 200: { description: 'Analytics payload' }, 403: errorResponse }
      }
    },
    '/org/orders/export': {
      get: {
        summary: 'Export organization orders as CSV (formula-injection escaped)',
        tags: ['Analytics'],
        security: authSecurity,
        responses: { 200: { description: 'CSV file' }, 403: errorResponse }
      }
    },
    '/org/audit-logs': {
      get: {
        summary: 'Immutable organization audit trail',
        tags: ['Compliance'],
        security: authSecurity,
        parameters: [
          { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } },
          { name: 'action', in: 'query', schema: { type: 'string' } }
        ],
        responses: { 200: { description: 'Audit logs' }, 403: errorResponse }
      }
    },
    '/org/api-keys': {
      get: {
        summary: 'List organization API keys',
        tags: ['Integrations'],
        security: authSecurity,
        responses: { 200: { description: 'API keys list' }, 403: errorResponse }
      },
      post: {
        summary: 'Issue scoped POS API key (scopes validated against ROLE_PERMISSIONS)',
        tags: ['Integrations'],
        security: authSecurity,
        responses: { 201: { description: 'API key issued (secret returned once)' }, 400: errorResponse, 403: errorResponse }
      }
    },
    '/org/api-keys/{id}': {
      delete: {
        summary: 'Revoke organization API key',
        tags: ['Integrations'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'API key revoked' }, 403: errorResponse, 404: errorResponse }
      }
    },
    '/org/webhooks': {
      get: {
        summary: 'List organization webhooks',
        tags: ['Integrations'],
        security: authSecurity,
        responses: { 200: { description: 'Webhooks list' }, 403: errorResponse }
      },
      post: {
        summary: 'Register encrypted HMAC-SHA256 webhook subscription (SSRF-guarded, HTTPS required in prod)',
        tags: ['Integrations'],
        security: authSecurity,
        responses: { 201: { description: 'Webhook created (signingSecret returned once)' }, 400: errorResponse, 403: errorResponse }
      }
    },
    '/org/webhooks/{id}': {
      delete: {
        summary: 'Delete organization webhook',
        tags: ['Integrations'],
        security: authSecurity,
        parameters: [idParam],
        responses: { 200: { description: 'Webhook deleted' }, 403: errorResponse, 404: errorResponse }
      }
    },
    '/org/webhooks/{id}/deliveries': {
      get: {
        summary: 'Inspect outbound webhook delivery history and retry status',
        tags: ['Integrations'],
        security: authSecurity,
        parameters: [idParam, { name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 200 } }],
        responses: { 200: { description: 'Delivery history' }, 403: errorResponse, 404: errorResponse }
      }
    },
    '/org/webhooks/{id}/deliveries/{deliveryId}/retry': {
      post: {
        summary: 'Manually retry a webhook delivery (enforces SSRF guard & redirect: error)',
        tags: ['Integrations'],
        security: authSecurity,
        parameters: [idParam, { name: 'deliveryId', in: 'path', required: true, schema: { type: 'integer', minimum: 1 } }],
        responses: { 200: { description: 'Retry result' }, 403: errorResponse, 404: errorResponse }
      }
    },
    '/admin/overview': {
      get: {
        summary: 'Platform-wide totals (requires platform_admin)',
        tags: ['Admin'],
        security: [{ sessionCookie: [] }],
        responses: { 200: { description: 'Platform overview' }, 401: errorResponse, 403: errorResponse }
      }
    },
    '/admin/organizations': {
      get: {
        summary: 'List all tenant organizations with counts (requires platform_admin)',
        tags: ['Admin'],
        security: [{ sessionCookie: [] }],
        responses: { 200: { description: 'Organizations list' }, 401: errorResponse, 403: errorResponse }
      }
    },
    '/admin/audit-logs': {
      get: {
        summary: 'Global audit log feed (requires platform_admin)',
        tags: ['Admin'],
        security: [{ sessionCookie: [] }],
        parameters: [{ name: 'limit', in: 'query', schema: { type: 'integer', minimum: 1, maximum: 300 } }],
        responses: { 200: { description: 'Global audit logs' }, 401: errorResponse, 403: errorResponse }
      }
    }
  }
};

function escapeHtml(value) {
  return String(value ?? '').replace(
    /[&<>"']/g,
    (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]
  );
}

export function createDocsRoutes() {
  const router = Router();

  router.get('/openapi.json', (_req, res) => {
    res.json(openApiSpec);
  });

  router.get('/', (_req, res) => {
    const rows = Object.entries(openApiSpec.paths).flatMap(([path, methods]) =>
      Object.entries(methods).map(([method, meta]) => `
        <tr>
          <td><span class="method ${escapeHtml(method)}">${escapeHtml(method.toUpperCase())}</span></td>
          <td><code>/api${escapeHtml(path)}</code></td>
          <td>${escapeHtml((meta.tags || []).join(', '))}</td>
          <td>${escapeHtml(meta.summary || '')}</td>
        </tr>
      `)
    ).join('');

    res.type('html').send(`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>LastPlate Enterprise API Reference</title>
  <link rel="stylesheet" href="/docs.css">
</head>
<body>
  <div class="wrap">
    <h1>${escapeHtml(openApiSpec.info.title)} <small>v${escapeHtml(openApiSpec.info.version)}</small></h1>
    <p>${escapeHtml(openApiSpec.info.description)}</p>
    <div class="links">
      <a class="btn" href="/api/docs/openapi.json">Download OpenAPI 3.1 JSON</a>
      <a class="btn alt" href="/api/health/ready">Readiness Probe</a>
      <a class="btn alt" href="/">Back to App</a>
    </div>
    <table>
      <thead><tr><th>Method</th><th>Endpoint</th><th>Domain</th><th>Description</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>
  </div>
</body>
</html>`);
  });

  return router;
}
