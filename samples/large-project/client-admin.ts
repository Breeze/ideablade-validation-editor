import type { ModelValidationMetadataMap } from 'ideablade-validation';

/** View models: identityViewMetadata. */
export const identityViewMetadata: ModelValidationMetadataMap = {
  DepartmentForm: {
    properties: {
      notes: {
        maxLength: 2000,
      },
      url: {
        rules: [{
          validator: 'pattern',
          id: 'URL_FORMAT',
          context: {
            expression: '^https?://\\S+$',
            flags: 'i',
            messageTemplate: '\'%displayName%\' must be a web address',
          },
        }],
      },
      amount: {
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
          },
        }],
      },
      zipcode: {
        required: true,
        rules: [{
          validator: 'zipCode',
        }],
      },
      percentage: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
            maxValue: 100,
          },
        }],
      },
    },
  },
  PerformanceReviewSearch: {
    properties: {
      amount: {
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }],
      },
      reference: {
        required: true,
        maxLength: 50,
      },
    },
  },
  EmergencyContactFilter: {
    properties: {
      reference: {
        maxLength: 2000,
      },
      email: {
        required: true,
        rules: [{
          validator: 'email',
        }],
      },
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  PositionSummary: {
    properties: {
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
      percentage: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
            maxValue: 100,
          },
        }],
      },
    },
  },
  TrainingWizard: {
    properties: {
      name: {
        required: true,
        maxLength: 30,
      },
      email: {
        required: true,
        rules: [{
          validator: 'email',
        }],
      },
      percentage: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
            maxValue: 100,
          },
        }],
      },
    },
  },
  LeaveRequestDialog: {
    properties: {
      name: {
        maxLength: 30,
      },
      status: {
        maxLength: 100,
      },
    },
  },
};

/** View models: tenantAdminMetadata. */
export const tenantAdminMetadata: ModelValidationMetadataMap = {
  KnowledgeArticleExport: {
    properties: {
      status: {
        required: true,
        maxLength: 2000,
      },
      priority: {
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }],
      },
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
      description: {
        required: true,
        maxLength: 30,
      },
      notes: {
        required: true,
        maxLength: 250,
      },
    },
  },
  TicketCommentSearch: {
    rules: [{
      validator: 'expression',
      id: 'END_AFTER_START',
      propertyNames: ['startDate', 'endDate'],
      context: {
        expression: '!model.startDate || !model.endDate || model.endDate >= model.startDate',
        messageTemplate: 'The end date must not be before the start date',
      },
    }],
    properties: {
      reference: {
        maxLength: 2000,
      },
      startDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
      notes: {
        required: true,
        maxLength: 2000,
      },
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  ServiceLevelForm: {
    properties: {
      phone: {
        rules: [{
          validator: 'phone',
        }],
      },
      priority: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
          },
        }],
      },
    },
  },
  HolidayForm: {
    properties: {
      code: {
        rules: [{
          validator: 'pattern',
          id: 'CODE_FORMAT',
          context: {
            expression: '^[A-Z]{2,4}-\\d{3,6}$',
            messageTemplate: '\'%displayName%\' must look like AB-123',
          },
        }],
      },
      amount: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
          },
        }],
      },
      startDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
      zipcode: {
        required: true,
        rules: [{
          validator: 'zipCode',
        }],
      },
      notes: {
        required: true,
        maxLength: 100,
      },
    },
  },
};

/** View models: auditViewMetadata. */
export const auditViewMetadata: ModelValidationMetadataMap = {
  SupplierProductDialog: {
    properties: {
      description: {
        maxLength: 250,
      },
      name: {
        maxLength: 100,
      },
      code: {
        required: true,
        rules: [{
          validator: 'pattern',
          id: 'CODE_FORMAT',
          context: {
            expression: '^[A-Z]{2,4}-\\d{3,6}$',
            messageTemplate: '\'%displayName%\' must look like AB-123',
          },
        }],
      },
      startDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  GoodsReceiptSummary: {
    properties: {
      description: {
        required: true,
        maxLength: 250,
      },
      email: {
        rules: [{
          validator: 'email',
        }],
      },
      name: {
        required: true,
        maxLength: 2000,
      },
      status: {
        required: true,
        maxLength: 250,
      },
    },
  },
  BinExport: {
    properties: {
      quantity: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }],
      },
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  PurchaseOrderLineForm: {
    properties: {
      reference: {
        maxLength: 30,
      },
      priority: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
          },
        }],
      },
      name: {
        maxLength: 250,
      },
    },
  },
  WarehouseExport: {
    properties: {
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
      email: {
        rules: [{
          validator: 'email',
        }],
      },
      notes: {
        maxLength: 100,
      },
      priority: {
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }, {
          validator: 'range',
          context: {
            minValue: 0,
          },
        }],
      },
      phone: {
        required: true,
        rules: [{
          validator: 'phone',
        }],
      },
    },
  },
};
