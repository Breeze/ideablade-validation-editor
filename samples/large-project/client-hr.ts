import type { ModelValidationMetadataMap } from 'ideablade-validation';

/** View models: hrViewMetadata. */
export const hrViewMetadata: ModelValidationMetadataMap = {
  SalesOrderLineSummary: {
    properties: {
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
      startDate: {
        rules: [{
          validator: 'date',
        }],
      },
      description: {
        required: true,
        maxLength: 100,
      },
      quantity: {
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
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
    },
  },
  QuoteLineEditor: {
    properties: {
      phone: {
        rules: [{
          validator: 'phone',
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
  ContractWizard: {
    properties: {
      percentage: {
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
      description: {
        required: true,
        maxLength: 50,
      },
    },
  },
  PriceListItemSearch: {
    properties: {
      endDate: {
        rules: [{
          validator: 'date',
        }],
      },
      percentage: {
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
      phone: {
        required: true,
        rules: [{
          validator: 'phone',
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
      name: {
        required: true,
        maxLength: 100,
      },
    },
  },
  CampaignSummary: {
    properties: {
      description: {
        maxLength: 100,
      },
      quantity: {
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
      priority: {
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }],
      },
      startDate: {
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  OpportunityFilter: {
    properties: {
      email: {
        required: true,
        rules: [{
          validator: 'email',
        }],
      },
      status: {
        maxLength: 250,
      },
    },
  },
  QuotePanel: {
    properties: {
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
      status: {
        required: true,
        maxLength: 30,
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
    },
  },
  PriceListItemSummary: {
    properties: {
      status: {
        maxLength: 2000,
      },
      zipcode: {
        rules: [{
          validator: 'zipCode',
        }],
      },
      notes: {
        maxLength: 250,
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
      email: {
        rules: [{
          validator: 'email',
        }],
      },
    },
  },
};

/** View models: hrAdminMetadata. */
export const hrAdminMetadata: ModelValidationMetadataMap = {
  AuditEntrySearch: {
    properties: {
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
      status: {
        required: true,
        maxLength: 250,
      },
      notes: {
        required: true,
        maxLength: 30,
      },
      reference: {
        maxLength: 50,
      },
      startDate: {
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  UserProfileExport: {
    properties: {
      name: {
        maxLength: 100,
      },
      reference: {
        required: true,
        maxLength: 30,
      },
      amount: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }],
      },
      status: {
        required: true,
        maxLength: 30,
      },
    },
  },
  TenantFilter: {
    properties: {
      description: {
        maxLength: 100,
      },
      notes: {
        maxLength: 50,
      },
      startDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  ApiKeyExport: {
    properties: {
      startDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
      description: {
        required: true,
        maxLength: 100,
      },
    },
  },
  UserProfileEditor: {
    properties: {
      zipcode: {
        rules: [{
          validator: 'zipCode',
        }],
      },
      url: {
        required: true,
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
      endDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
      description: {
        required: true,
        maxLength: 250,
      },
    },
  },
  RolePanel: {
    properties: {
      quantity: {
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
      priority: {
        required: true,
        rules: [{
          validator: 'numeric',
          context: {
            allowDecimals: true,
          },
        }],
      },
    },
  },
  ApiKeyPanel: {
    properties: {
      name: {
        required: true,
        maxLength: 2000,
      },
      quantity: {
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
  TenantSettingDialog: {
    properties: {
      percentage: {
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
      reference: {
        required: true,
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
    },
  },
};
