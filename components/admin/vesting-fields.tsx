"use client";

// Vesting template picker shared by the admin forms (Add allocation, Add member, Set vesting,
// Company default). The terms behind each template live in lib/vesting-templates.ts.
import { VESTING_TEMPLATES, MAX_VESTING_MONTHS, templateToTerms, describeVestingTerms, type VestingTemplateId } from "@/lib/vesting-templates";

export interface VestingChoice {
  templateId: VestingTemplateId;
  custom: { cliffMonths: string; totalMonths: string; yearlyPercentages: string };
}

/** Request body for the admin routes: { template, cliffMonths?, totalMonths?, yearlyPercentages? }. */
export function vestingRequestBody(v: VestingChoice): Record<string, unknown> {
  if (v.templateId !== "custom") return { template: v.templateId };
  return {
    template: "custom",
    cliffMonths: v.custom.cliffMonths,
    totalMonths: v.custom.totalMonths,
    yearlyPercentages: v.custom.yearlyPercentages,
  };
}

/** The error the form shows before sending, or null. */
export function vestingChoiceError(v: VestingChoice): string | null {
  const r = templateToTerms(v.templateId, v.custom);
  return "error" in r ? r.error : null;
}

const inputClass = "mt-1 w-full rounded-md border border-input bg-background px-3 py-2 text-sm";

export function VestingFields({
  value,
  onChange,
  idPrefix,
  label = "Vesting *",
}: {
  value: VestingChoice;
  onChange: (v: VestingChoice) => void;
  idPrefix: string;
  label?: string;
}) {
  const preview = templateToTerms(value.templateId, value.custom);
  return (
    <div className="space-y-2">
      <label htmlFor={`${idPrefix}-template`} className="text-xs font-medium text-muted-foreground">
        {label}
      </label>
      <select
        id={`${idPrefix}-template`}
        value={value.templateId}
        onChange={(e) => onChange({ ...value, templateId: e.target.value as VestingTemplateId })}
        className={inputClass}
      >
        {VESTING_TEMPLATES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
      {value.templateId === "custom" && (
        <div className="grid grid-cols-3 gap-2">
          <div>
            <label htmlFor={`${idPrefix}-cliff`} className="text-xs text-muted-foreground">
              Cliff (months)
            </label>
            <input
              id={`${idPrefix}-cliff`}
              type="number"
              min={0}
              max={MAX_VESTING_MONTHS}
              value={value.custom.cliffMonths}
              onChange={(e) => onChange({ ...value, custom: { ...value.custom, cliffMonths: e.target.value } })}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-length`} className="text-xs text-muted-foreground">
              Length (months)
            </label>
            <input
              id={`${idPrefix}-length`}
              type="number"
              min={0}
              max={MAX_VESTING_MONTHS}
              value={value.custom.totalMonths}
              onChange={(e) => onChange({ ...value, custom: { ...value.custom, totalMonths: e.target.value } })}
              className={inputClass}
            />
          </div>
          <div>
            <label htmlFor={`${idPrefix}-yearly`} className="text-xs text-muted-foreground">
              Yearly % (empty = linear)
            </label>
            <input
              id={`${idPrefix}-yearly`}
              type="text"
              placeholder="10/20/30/40"
              value={value.custom.yearlyPercentages}
              onChange={(e) => onChange({ ...value, custom: { ...value.custom, yearlyPercentages: e.target.value } })}
              className={inputClass}
            />
          </div>
        </div>
      )}
      <p className={`text-xs ${"error" in preview ? "text-destructive" : "text-muted-foreground"}`}>
        {"error" in preview ? preview.error : describeVestingTerms(preview.terms)}
      </p>
    </div>
  );
}
