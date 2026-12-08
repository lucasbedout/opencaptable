// Open Cap Format (OCF) v1.2.0: the subset of objects Open Cap Table writes and reads.
// Hand-written from the OCF JSON schemas (https://github.com/Open-Cap-Table-Coalition/Open-Cap-Format-OCF,
// tag v1.2.0, schema/). Copyright (c) 2024 Open Cap Table Coalition (https://opencaptablecoalition.com),
// OCF Schema and Documentation License v1.0.1. The verbatim schemas are in ./vendor (used by tests).
// Pure types and constants: client-safe.

export const OCF_VERSION = "1.2.0";

/** Numbers are decimal strings in OCF ("^[+-]?[0-9]+(\.[0-9]{1,10})?$"). */
export type OcfNumeric = string;
export interface OcfMonetary {
  amount: OcfNumeric;
  currency: string;
}

export interface OcfObject {
  id: string;
  object_type: string;
  comments?: string[];
  [key: string]: unknown;
}

export interface OcfFileRef {
  filepath: string;
  md5: string;
}

export interface OcfManifest {
  ocf_version: string;
  file_type: "OCF_MANIFEST_FILE";
  issuer: OcfObject & { legal_name: string; formation_date: string; country_of_formation: string; dba?: string };
  as_of: string;
  generated_at: string;
  comments?: string[];
  stock_plans_files: OcfFileRef[];
  stock_legend_templates_files: OcfFileRef[];
  stock_classes_files: OcfFileRef[];
  vesting_terms_files: OcfFileRef[];
  valuations_files: OcfFileRef[];
  transactions_files: OcfFileRef[];
  stakeholders_files: OcfFileRef[];
  financings_files?: OcfFileRef[];
  documents_files?: OcfFileRef[];
}

/** Manifest list key -> file_type of the files it lists. */
export const OCF_FILE_LISTS = {
  stakeholders_files: "OCF_STAKEHOLDERS_FILE",
  stock_classes_files: "OCF_STOCK_CLASSES_FILE",
  stock_plans_files: "OCF_STOCK_PLANS_FILE",
  vesting_terms_files: "OCF_VESTING_TERMS_FILE",
  valuations_files: "OCF_VALUATIONS_FILE",
  transactions_files: "OCF_TRANSACTIONS_FILE",
  stock_legend_templates_files: "OCF_STOCK_LEGEND_TEMPLATES_FILE",
  financings_files: "OCF_FINANCINGS_FILE",
  documents_files: "OCF_DOCUMENTS_FILE",
} as const;
export type OcfFileList = keyof typeof OCF_FILE_LISTS;

export interface OcfItemsFile {
  file_type: string;
  items: OcfObject[];
}

/** The parsed package: the manifest and every object of every file it lists, by list. */
export interface OcfPackage {
  manifest: OcfManifest;
  objects: Record<OcfFileList, OcfObject[]>;
}

/** Marker comment Open Cap Table puts on the objects it writes, so its own exports round-trip exactly. */
export const OCT_MARKER = "opencaptable:";
