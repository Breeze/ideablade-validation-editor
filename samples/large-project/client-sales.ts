import type { ModelValidationMetadataMap } from 'ideablade-validation';

/** View models: salesViewMetadata. */
export const salesViewMetadata: ModelValidationMetadataMap = {
  ExpenseReportFilter: {
    condition: '!model.isDeleted',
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
      startDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  TimeEntryDialog: {
    properties: {
      notes: {
        required: true,
        maxLength: 30,
      },
      email: {
        required: true,
        rules: [{
          validator: 'email',
        }],
      },
      endDate: {
        required: true,
        rules: [{
          validator: 'date',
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
    },
  },
  TaskDependencyExport: {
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
      name: {
        required: true,
        maxLength: 30,
      },
      notes: {
        maxLength: 250,
      },
      endDate: {
        required: true,
        rules: [{
          validator: 'date',
        }],
      },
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
      startDate: {
        rules: [{
          validator: 'date',
        }],
      },
    },
  },
  ProjectPhaseDialog: {
    properties: {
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
      zipcode: {
        rules: [{
          validator: 'zipCode',
        }],
      },
      name: {
        required: true,
        maxLength: 100,
      },
      status: {
        required: true,
        maxLength: 100,
      },
    },
  },
  ExpenseEditor: {
    properties: {
      phone: {
        required: true,
        rules: [{
          validator: 'phone',
        }],
      },
      reference: {
        maxLength: 50,
      },
    },
  },
  TaskImport: {
    properties: {
      status: {
        maxLength: 250,
      },
      reference: {
        required: true,
        maxLength: 100,
      },
    },
  },
  IssueImport: {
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
      name: {
        required: true,
        maxLength: 2000,
      },
    },
  },
};
