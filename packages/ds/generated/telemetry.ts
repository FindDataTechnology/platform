// 自动生成（scripts/gen.mjs）——勿手改。来源：contract/telemetry.json + contract/components/*.json
export const TELEMETRY_SCHEMA = 1;
export const GLOBAL_EVENTS = ["render","violation"] as const;
export const DENY_FIELDS = new Set(["children","label","placeholder","value","defaultvalue","title","description","message","text","content","email","phone","name","address","token","password"]);
export const EVENTS: Record<string, readonly string[]> = {
  "Button": [
    "render",
    "violation",
    "press"
  ],
  "Card": [
    "render",
    "violation"
  ],
  "Checkbox": [
    "render",
    "violation",
    "toggle"
  ],
  "DatePicker": [
    "render",
    "violation",
    "pick"
  ],
  "Divider": [
    "render",
    "violation"
  ],
  "Empty": [
    "render",
    "violation",
    "action_press"
  ],
  "FormField": [
    "render",
    "violation",
    "error_shown"
  ],
  "Input": [
    "render",
    "violation",
    "change",
    "blur"
  ],
  "Modal": [
    "render",
    "violation",
    "open",
    "close"
  ],
  "Pagination": [
    "render",
    "violation",
    "page_change"
  ],
  "Select": [
    "render",
    "violation",
    "pick"
  ],
  "Spinner": [
    "render",
    "violation"
  ],
  "Stack": [
    "render",
    "violation"
  ],
  "Switch": [
    "render",
    "violation",
    "toggle"
  ],
  "Table": [
    "render",
    "violation",
    "empty_shown"
  ],
  "Tag": [
    "render",
    "violation"
  ],
  "Text": [
    "render",
    "violation"
  ],
  "Textarea": [
    "render",
    "violation",
    "change",
    "blur"
  ]
};
export const PROPS: Record<string, readonly string[]> = {
  "Button": [
    "label",
    "variant",
    "size",
    "isIconOnly",
    "loading",
    "disabled",
    "onPress"
  ],
  "Card": [
    "size",
    "elevation",
    "title",
    "children"
  ],
  "Checkbox": [
    "checked",
    "defaultChecked",
    "indeterminate",
    "onChange",
    "size",
    "label"
  ],
  "DatePicker": [
    "value",
    "onChange",
    "min",
    "max",
    "size",
    "label"
  ],
  "Divider": [
    "orientation",
    "label"
  ],
  "Empty": [
    "title",
    "description",
    "action",
    "size"
  ],
  "FormField": [
    "label",
    "description",
    "error",
    "required",
    "children"
  ],
  "Input": [
    "label",
    "value",
    "defaultValue",
    "onChange",
    "placeholder",
    "status",
    "size",
    "disabled",
    "readOnly"
  ],
  "Modal": [
    "open",
    "title",
    "children",
    "footer",
    "onClose",
    "size"
  ],
  "Pagination": [
    "page",
    "pageCount",
    "total",
    "onChange",
    "size"
  ],
  "Select": [
    "value",
    "placeholder",
    "options",
    "onChange",
    "size",
    "status",
    "label"
  ],
  "Spinner": [
    "size",
    "label"
  ],
  "Stack": [
    "direction",
    "gap",
    "children"
  ],
  "Switch": [
    "checked",
    "onChange",
    "size",
    "disabled",
    "label"
  ],
  "Table": [
    "columns",
    "rows",
    "rowKey",
    "density",
    "loading"
  ],
  "Tag": [
    "tone",
    "size",
    "children"
  ],
  "Text": [
    "as",
    "size",
    "tone",
    "weight",
    "truncate",
    "children"
  ],
  "Textarea": [
    "label",
    "value",
    "defaultValue",
    "onChange",
    "placeholder",
    "rows",
    "maxLength",
    "status",
    "size",
    "disabled",
    "readOnly"
  ]
};
export const REQ: Record<string, readonly string[]> = {
  "Button": [
    "label"
  ],
  "Card": [
    "children"
  ],
  "Checkbox": [
    "label"
  ],
  "DatePicker": [
    "onChange",
    "label"
  ],
  "Divider": [],
  "Empty": [
    "title"
  ],
  "FormField": [
    "label",
    "children"
  ],
  "Input": [],
  "Modal": [
    "open",
    "title",
    "children",
    "onClose"
  ],
  "Pagination": [
    "page",
    "pageCount",
    "onChange"
  ],
  "Select": [
    "options",
    "onChange",
    "label"
  ],
  "Spinner": [],
  "Stack": [
    "children"
  ],
  "Switch": [
    "checked",
    "onChange",
    "label"
  ],
  "Table": [
    "columns",
    "rows",
    "rowKey"
  ],
  "Tag": [
    "children"
  ],
  "Text": [],
  "Textarea": []
};
export const VARIANTS: Record<string, Record<string, readonly string[]>> = {
  "Button": {
    "variant": [
      "primary",
      "secondary",
      "ghost",
      "danger"
    ],
    "size": [
      "sm",
      "md",
      "lg"
    ]
  },
  "Card": {
    "size": [
      "sm",
      "md",
      "lg"
    ],
    "elevation": [
      "flat",
      "raised"
    ]
  },
  "Checkbox": {
    "size": [
      "sm",
      "md"
    ]
  },
  "DatePicker": {
    "size": [
      "sm",
      "md",
      "lg"
    ]
  },
  "Divider": {
    "orientation": [
      "horizontal",
      "vertical"
    ]
  },
  "Empty": {
    "size": [
      "sm",
      "md"
    ]
  },
  "FormField": {
    "size": [
      "sm",
      "md"
    ],
    "status": [
      "default",
      "error"
    ]
  },
  "Input": {
    "size": [
      "sm",
      "md",
      "lg"
    ],
    "status": [
      "default",
      "error"
    ]
  },
  "Modal": {
    "size": [
      "sm",
      "md",
      "lg"
    ]
  },
  "Pagination": {
    "size": [
      "sm",
      "md"
    ]
  },
  "Select": {
    "size": [
      "sm",
      "md",
      "lg"
    ],
    "status": [
      "default",
      "error"
    ]
  },
  "Spinner": {
    "size": [
      "sm",
      "md",
      "lg"
    ]
  },
  "Stack": {
    "direction": [
      "column",
      "row"
    ],
    "gap": [
      "0",
      "1",
      "2",
      "3",
      "4",
      "6",
      "8"
    ]
  },
  "Switch": {
    "size": [
      "sm",
      "md"
    ]
  },
  "Table": {
    "density": [
      "compact",
      "normal"
    ]
  },
  "Tag": {
    "tone": [
      "neutral",
      "brand",
      "success",
      "warning",
      "danger"
    ],
    "size": [
      "sm",
      "md"
    ]
  },
  "Text": {
    "size": [
      "sm",
      "md",
      "lg",
      "xl"
    ],
    "tone": [
      "primary",
      "secondary",
      "inverse",
      "danger"
    ]
  },
  "Textarea": {
    "size": [
      "sm",
      "md",
      "lg"
    ],
    "status": [
      "default",
      "error"
    ]
  }
};
