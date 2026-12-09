import {
  NOMINATION_STATUSES,
  cleanText,
  isHttpsUrl,
  isValidEmail,
  normalizeCoordinate,
  normalizeCriteriaList
} from "./validation.js";

const SUBMISSION_ROLES = Object.freeze(["self", "someone-else", "organisation"]);
const EVIDENCE_RIGHTS_STATUSES = Object.freeze([
  "own-work",
  "permission-granted",
  "public-domain-or-open-license",
  "public-web-reference",
  "unknown-needs-review"
]);
const NOMINATION_PRIVATE_EVIDENCE_VISIBILITY = "nomination-private";
// Rights that allow a sanitized copy of an uploaded photograph to appear on the public place page,
// once the contributor has also ticked the (initially unticked) publication box.
const PUBLISHABLE_EVIDENCE_RIGHTS_STATUSES = Object.freeze([
  "own-work",
  "permission-granted",
  "public-domain-or-open-license"
]);
const PHOTO_CREDIT_MAX_LENGTH = 100;
const PHOTO_PUBLICATION_FIELDS = Object.freeze(["photoPublication", "photoCredit", "photoPublicationUpdatedAt"]);
const NOMINATION_EVIDENCE_STORAGE_ROOT = "nomination-evidence";
const NOMINATION_EVIDENCE_ALLOWED_CONTENT_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
  "image/gif"
]);
const NOMINATION_EVIDENCE_MAX_FILE_SIZE = 5 * 1024 * 1024;
const UPLOADED_EVIDENCE_FIELDS = Object.freeze([
  "evidenceStoragePath",
  "evidenceFileName",
  "evidenceFileContentType",
  "evidenceFileSize",
  "evidenceUploadedAt",
  "evidenceUploadedByUid"
]);
// Private links to a Heritage Collector record. firestore.rules checks who owns it.
const COLLECTOR_NOMINATION_FIELDS = Object.freeze([
  "sourceDeviceRecordId",
  "sourceAttempt",
  "evidencePhotos"
]);
const PUBLIC_NOMINATION_FIELDS = Object.freeze([
  "title",
  "assetType",
  "period",
  "area",
  "address",
  "lat",
  "lng",
  "description",
  "localSignificanceSummary",
  "heritageCriteria",
  "criteriaExplanation",
  "condition",
  "communityUse",
  "sourceReference",
  "evidenceImageUrl",
  "evidenceImageCaption",
  "evidenceSourceCredit",
  "evidenceRightsStatus",
  "evidencePermissionConfirmed",
  "evidenceVisibility",
  ...UPLOADED_EVIDENCE_FIELDS,
  ...COLLECTOR_NOMINATION_FIELDS,
  ...PHOTO_PUBLICATION_FIELDS,
  "nominatorDisplayName",
  "nominatorEmail",
  "organisationName",
  "submittedOnBehalfOf",
  "submittedByUid",
  "submitterEmail",
  "submitterDisplayName",
  "submissionAuthType",
  "termsAccepted",
  "privacyAccepted",
  "nominationStatus",
  "createdAt",
  "updatedAt",
  "submittedAt"
]);
const NOMINATION_CREATE_ALLOWED_FIELDS = Object.freeze([
  ...PUBLIC_NOMINATION_FIELDS,
  "evidenceCaption",
  "photoUrl",
  "photoDescription"
]);
const REQUIRED_NOMINATION_CREATE_FIELDS = Object.freeze([
  "title",
  "address",
  "description",
  "localSignificanceSummary",
  "heritageCriteria",
  "criteriaExplanation",
  "nominatorEmail",
  "submittedByUid",
  "submitterEmail",
  "submissionAuthType",
  "termsAccepted",
  "privacyAccepted",
  "nominationStatus",
  "createdAt",
  "updatedAt",
  "submittedAt"
]);
const DEBUG_EVIDENCE_FIELDS = Object.freeze([
  "evidenceImageUrl",
  "evidenceImageCaption",
  "evidenceSourceCredit",
  "evidenceRightsStatus",
  "evidencePermissionConfirmed",
  "evidenceVisibility",
  ...UPLOADED_EVIDENCE_FIELDS
]);
const PUBLIC_DISALLOWED_NOMINATION_FIELDS = Object.freeze([
  "adminNotes",
  "adminHistoricInterest",
  "adminArchitecturalInterest",
  "adminCommunityValue",
  "adminConditionRisk",
  "adminAssessmentSummary",
  "reviewHistory",
  "promotedPlaceId",
  "promotedAt",
  "communityPlaces"
]);
const FIELD_LIMITS = Object.freeze({
  title: 160,
  assetType: 100,
  period: 160,
  area: 160,
  address: 1000,
  description: 5000,
  localSignificanceSummary: 2000,
  criteriaExplanation: 5000,
  condition: 1500,
  communityUse: 1500,
  sourceReference: 2000,
  evidenceImageUrl: 1000,
  evidenceImageCaption: 300,
  evidenceSourceCredit: 300,
  evidenceRightsStatus: 64,
  evidenceStoragePath: 1000,
  evidenceFileName: 255,
  evidenceFileContentType: 80,
  evidenceUploadedByUid: 128,
  nominatorDisplayName: 120,
  nominatorEmail: 254,
  organisationName: 180
});
const REQUIRED_TEXT_FIELDS = Object.freeze([
  ["title", "Enter the place or asset name."],
  ["address", "Enter an address or clear location description."],
  ["description", "Describe the place."],
  ["localSignificanceSummary", "Explain why the place matters locally."],
  ["criteriaExplanation", "Explain the evidence for the selected criteria."],
  ["nominatorEmail", "Enter an email address for admin follow-up."]
]);

function getInitialNominationStatus() {
  return NOMINATION_STATUSES.includes("submitted") ? "submitted" : "submitted";
}

function normalizeNominationTextFields(values = {}) {
  return Object.keys(FIELD_LIMITS).reduce((normalized, field) => {
    const value = cleanText(values[field]);
    const limit = FIELD_LIMITS[field];
    if (limit && value.length > limit) {
      throw new Error(`${field} is too long.`);
    }
    normalized[field] = value;
    return normalized;
  }, {});
}

function normalizeNominationCoordinates(values = {}) {
  const lat = normalizeCoordinate(values.lat);
  const lng = normalizeCoordinate(values.lng);

  if (values.lat !== undefined && cleanText(values.lat) && (lat === null || lat < -90 || lat > 90)) {
    throw new Error("Enter a valid latitude.");
  }
  if (values.lng !== undefined && cleanText(values.lng) && (lng === null || lng < -180 || lng > 180)) {
    throw new Error("Enter a valid longitude.");
  }

  return { lat, lng };
}

function normalizeNominationCriteria(value) {
  return normalizeCriteriaList(value);
}

function validateNominationRequiredFields(values = {}) {
  const errors = [];

  REQUIRED_TEXT_FIELDS.forEach(([field, message]) => {
    if (!cleanText(values[field])) {
      errors.push(message);
    }
  });

  if (cleanText(values.nominatorEmail) && !isValidEmail(values.nominatorEmail)) {
    errors.push("Enter a valid email address.");
  }

  const criteria = normalizeNominationCriteria(values.heritageCriteria);
  if (criteria.length === 0) {
    errors.push("Select at least one community heritage criterion.");
  }

  return errors;
}

function validateNominationEvidenceFields(values = {}) {
  const errors = [];
  const evidenceImageUrl = cleanText(values.evidenceImageUrl);
  const evidencePermissionConfirmed = values.evidencePermissionConfirmed === true;

  if (evidenceImageUrl && !isHttpsUrl(evidenceImageUrl)) {
    errors.push("Evidence image URL must begin with https://.");
  }

  if (!evidenceImageUrl) {
    return errors;
  }

  if (!evidencePermissionConfirmed) {
    errors.push("Confirm that the evidence link can be shared for review.");
  }

  return errors;
}

function validatePhotoPublicationChoice(values = {}) {
  if (values.photoPublicationAllowed !== true) return [];
  const errors = [];
  if (!hasUploadedEvidenceMetadata(values)) {
    errors.push("Upload a photograph before allowing it to be published.");
  }
  if (!PUBLISHABLE_EVIDENCE_RIGHTS_STATUSES.includes(cleanText(values.evidenceRightsStatus))) {
    errors.push("Photographs can be published only if you took them, have permission, or they are openly licensed.");
  }
  const credit = cleanText(values.photoCredit);
  if (credit.length > PHOTO_CREDIT_MAX_LENGTH || /[<>]/.test(credit)) {
    errors.push(`The photo credit must be at most ${PHOTO_CREDIT_MAX_LENGTH} characters, without < or >.`);
  }
  return errors;
}

function hasUploadedEvidenceMetadata(values = {}) {
  return UPLOADED_EVIDENCE_FIELDS.some((field) => {
    if (field === "evidenceFileSize" || field === "evidenceUploadedAt") {
      return values[field] !== undefined && values[field] !== null && values[field] !== "";
    }
    return Boolean(cleanText(values[field]));
  });
}

function isValidEvidenceStoragePathForUid(storagePath, uid) {
  const cleanStoragePath = cleanText(storagePath);
  const cleanUid = cleanText(uid);
  if (!cleanStoragePath || !cleanUid) return false;
  const parts = cleanStoragePath.split("/");
  return parts.length === 4
    && parts[0] === NOMINATION_EVIDENCE_STORAGE_ROOT
    && parts[1] === cleanUid
    && parts.slice(2).every(Boolean);
}

function normalizeEvidenceFileSize(value) {
  if (value === undefined || value === null || value === "") return null;
  const numericValue = Number(value);
  return Number.isInteger(numericValue) ? numericValue : null;
}

function validateUploadedEvidenceMetadata(values = {}, ownershipMetadata = null) {
  if (!hasUploadedEvidenceMetadata(values)) return [];

  const errors = [];
  const uploadedByUid = cleanText(values.evidenceUploadedByUid);
  const storagePath = cleanText(values.evidenceStoragePath);
  const contentType = cleanText(values.evidenceFileContentType);
  const fileSize = normalizeEvidenceFileSize(values.evidenceFileSize);
  const ownerUid = cleanText(ownershipMetadata?.submittedByUid);

  if (!ownerUid) {
    errors.push("Please sign in before attaching uploaded nomination evidence.");
  }
  if (!uploadedByUid) {
    errors.push("Uploaded evidence submitter is required.");
  }
  if (ownerUid && uploadedByUid && uploadedByUid !== ownerUid) {
    errors.push("Uploaded evidence submitter must match the signed-in account.");
  }
  if (!isValidEvidenceStoragePathForUid(storagePath, uploadedByUid)) {
    errors.push("Uploaded evidence storage path is invalid.");
  }
  if (!NOMINATION_EVIDENCE_ALLOWED_CONTENT_TYPES.includes(contentType)) {
    errors.push("Uploaded evidence file type must be jpeg, png, webp, or gif.");
  }
  if (!fileSize || fileSize > NOMINATION_EVIDENCE_MAX_FILE_SIZE) {
    errors.push("Uploaded evidence file size is invalid.");
  }
  if (cleanText(values.evidenceVisibility) && cleanText(values.evidenceVisibility) !== NOMINATION_PRIVATE_EVIDENCE_VISIBILITY) {
    errors.push("Uploaded evidence must stay private for nomination review.");
  }
  if (values.evidencePermissionConfirmed !== true) {
    errors.push("Confirm that the uploaded evidence can be shared for review.");
  }

  return errors;
}

function validateNominationAgreements(values = {}) {
  const requiredAcknowledgements = [
    "projectPositionAccepted",
    "reviewAccepted",
    "privacyAccepted",
    "termsAccepted"
  ];

  return requiredAcknowledgements.every((field) => values[field] === true)
    ? []
    : ["Accept all required terms and privacy acknowledgements."];
}

function validateSubmissionRole(value) {
  return SUBMISSION_ROLES.includes(cleanText(value))
    ? []
    : ["Select who the nomination is being submitted for."];
}

function getNominationValidationErrors(values = {}, options = {}) {
  return [
    ...validateNominationRequiredFields(values),
    ...validateNominationEvidenceFields(values),
    ...validateUploadedEvidenceMetadata(values, options.ownershipMetadata),
    ...validatePhotoPublicationChoice(values),
    ...validateNominationAgreements(values),
    ...validateSubmissionRole(values.submittedOnBehalfOf)
  ];
}

function stripPublicDisallowedNominationFields(value) {
  if (Array.isArray(value)) {
    return value.map(stripPublicDisallowedNominationFields);
  }

  if (!value || typeof value !== "object") {
    return value;
  }

  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) {
    return value;
  }

  return Object.entries(value).reduce((clean, [key, entry]) => {
    if (PUBLIC_DISALLOWED_NOMINATION_FIELDS.includes(key)) {
      return clean;
    }
    clean[key] = stripPublicDisallowedNominationFields(entry);
    return clean;
  }, {});
}

function addOptionalText(payload, field, value) {
  const cleanValue = cleanText(value);
  if (cleanValue) payload[field] = cleanValue;
}

function sanitizePublicNominationPayload(payload = {}) {
  return Object.entries(payload).reduce((clean, [key, entry]) => {
    if (!PUBLIC_NOMINATION_FIELDS.includes(key) || entry === undefined) {
      return clean;
    }

    if (
      entry === ""
      && [
        "assetType",
        "period",
        "area",
        "condition",
        "communityUse",
        "sourceReference",
        "evidenceImageUrl",
        "evidenceImageCaption",
        "evidenceSourceCredit",
        "evidenceRightsStatus",
        "evidenceVisibility",
        "evidenceStoragePath",
        "evidenceFileName",
        "evidenceFileContentType",
        "evidenceUploadedByUid",
        "nominatorDisplayName",
        "organisationName",
        "submitterDisplayName"
      ].includes(key)
    ) {
      return clean;
    }

    clean[key] = entry;
    return clean;
  }, {});
}

function buildNominationOwnershipMetadata(user = {}) {
  const uid = cleanText(user.submittedByUid || user.uid);
  const submitterEmail = cleanText(user.submitterEmail || user.email);
  const submissionAuthType = cleanText(user.submissionAuthType) || "signedIn";

  if (!uid || !submitterEmail || submissionAuthType !== "signedIn") {
    throw new Error("Please sign in before submitting a place nomination.");
  }

  const ownership = {
    submittedByUid: uid,
    submitterEmail,
    submissionAuthType
  };

  const submitterDisplayName = cleanText(user.submitterDisplayName || user.displayName);
  if (submitterDisplayName) {
    ownership.submitterDisplayName = submitterDisplayName;
  }

  return ownership;
}

function buildSubmittedNominationPayload(values = {}, timestamps = {}) {
  const cleanValues = stripPublicDisallowedNominationFields(values);
  const textValues = normalizeNominationTextFields(cleanValues);
  const heritageCriteria = normalizeNominationCriteria(cleanValues.heritageCriteria);
  const ownershipMetadata = timestamps.ownershipMetadata
    ? buildNominationOwnershipMetadata(timestamps.ownershipMetadata)
    : null;
  const errors = getNominationValidationErrors(
    { ...cleanValues, ...textValues, heritageCriteria },
    { ownershipMetadata }
  );

  if (errors.length > 0) {
    throw new Error(errors[0]);
  }

  const payload = {
    title: textValues.title,
    address: textValues.address,
    description: textValues.description,
    localSignificanceSummary: textValues.localSignificanceSummary,
    heritageCriteria,
    criteriaExplanation: textValues.criteriaExplanation,
    nominatorEmail: textValues.nominatorEmail,
    submittedOnBehalfOf: cleanText(cleanValues.submittedOnBehalfOf),
    termsAccepted: true,
    privacyAccepted: true,
    nominationStatus: getInitialNominationStatus()
  };

  addOptionalText(payload, "assetType", textValues.assetType);
  addOptionalText(payload, "period", textValues.period);
  addOptionalText(payload, "area", textValues.area);
  addOptionalText(payload, "condition", textValues.condition);
  addOptionalText(payload, "communityUse", textValues.communityUse);
  addOptionalText(payload, "sourceReference", textValues.sourceReference);
  addOptionalText(payload, "evidenceImageUrl", textValues.evidenceImageUrl);
  addOptionalText(payload, "evidenceSourceCredit", textValues.evidenceSourceCredit);
  if (textValues.evidenceImageUrl) {
    if (!cleanText(textValues.evidenceRightsStatus)) {
      addOptionalText(payload, "evidenceImageCaption", textValues.evidenceImageCaption);
    }
    addOptionalText(payload, "evidenceRightsStatus", textValues.evidenceRightsStatus);
    payload.evidencePermissionConfirmed = cleanValues.evidencePermissionConfirmed === true;
    payload.evidenceVisibility = NOMINATION_PRIVATE_EVIDENCE_VISIBILITY;
  }
  if (hasUploadedEvidenceMetadata(cleanValues)) {
    addOptionalText(payload, "evidenceImageCaption", textValues.evidenceImageCaption);
    addOptionalText(payload, "evidenceRightsStatus", textValues.evidenceRightsStatus);
    addOptionalText(payload, "evidenceStoragePath", textValues.evidenceStoragePath);
    addOptionalText(payload, "evidenceFileName", textValues.evidenceFileName);
    addOptionalText(payload, "evidenceFileContentType", textValues.evidenceFileContentType);
    addOptionalText(payload, "evidenceUploadedByUid", textValues.evidenceUploadedByUid);
    payload.evidenceFileSize = normalizeEvidenceFileSize(cleanValues.evidenceFileSize);
    if (cleanValues.evidenceUploadedAt !== undefined && cleanValues.evidenceUploadedAt !== null && cleanValues.evidenceUploadedAt !== "") {
      payload.evidenceUploadedAt = cleanValues.evidenceUploadedAt;
    }
    payload.evidencePermissionConfirmed = true;
    payload.evidenceVisibility = NOMINATION_PRIVATE_EVIDENCE_VISIBILITY;
    // The choice is recorded either way, so it is clear the contributor was asked.
    if (timestamps.photoPublicationUpdatedAt) {
      const allowed = cleanValues.photoPublicationAllowed === true;
      payload.photoPublication = allowed ? "allowed" : "not-allowed";
      const credit = cleanText(cleanValues.photoCredit).slice(0, PHOTO_CREDIT_MAX_LENGTH);
      if (allowed && credit) payload.photoCredit = credit;
      payload.photoPublicationUpdatedAt = timestamps.photoPublicationUpdatedAt;
    }
  }
  addOptionalText(payload, "nominatorDisplayName", textValues.nominatorDisplayName);
  addOptionalText(payload, "organisationName", textValues.organisationName);

  const { lat, lng } = normalizeNominationCoordinates(cleanValues);
  if (lat !== null) payload.lat = lat;
  if (lng !== null) payload.lng = lng;

  if (cleanText(cleanValues.sourceDeviceRecordId)) {
    COLLECTOR_NOMINATION_FIELDS.forEach((field) => {
      if (cleanValues[field] !== undefined) payload[field] = cleanValues[field];
    });
  }

  ["createdAt", "updatedAt", "submittedAt"].forEach((field) => {
    if (timestamps[field]) payload[field] = timestamps[field];
  });

  if (ownershipMetadata) {
    Object.assign(payload, ownershipMetadata);
  }

  return sanitizePublicNominationPayload(payload);
}

function buildNominationDraftFromFormValues(values = {}) {
  return stripPublicDisallowedNominationFields({
    ...values,
    heritageCriteria: normalizeNominationCriteria(values.heritageCriteria),
    ...normalizeNominationCoordinates(values)
  });
}

function getFieldType(value) {
  if (Array.isArray(value)) return "array";
  if (value === null) return "null";
  return typeof value;
}

function redactUid(uid) {
  const value = cleanText(uid);
  if (!value) return "";
  if (value.length <= 8) return `${value.slice(0, 1)}...${value.slice(-1)}`;
  return `${value.slice(0, 4)}...${value.slice(-4)}`;
}

function buildNominationDebugSummary(payload = {}) {
  const keys = Object.keys(payload).sort();
  const fieldTypes = Object.fromEntries(keys.map((field) => [field, getFieldType(payload[field])]));
  const missingRequiredFields = REQUIRED_NOMINATION_CREATE_FIELDS.filter((field) => !keys.includes(field));
  const forbiddenExtraFields = keys.filter((field) => !NOMINATION_CREATE_ALLOWED_FIELDS.includes(field));
  const undefinedFields = Object.entries(payload)
    .filter(([, value]) => value === undefined)
    .map(([field]) => field)
    .sort();

  return {
    keys,
    fieldTypes,
    evidence: Object.fromEntries(DEBUG_EVIDENCE_FIELDS.map((field) => [field, payload[field]])),
    submittedByUidPresent: Boolean(cleanText(payload.submittedByUid)),
    submittedByUidRedacted: redactUid(payload.submittedByUid),
    submitterEmail: payload.submitterEmail || "",
    nominationStatus: payload.nominationStatus || "",
    submissionAuthType: payload.submissionAuthType || "",
    termsAccepted: payload.termsAccepted === true,
    privacyAccepted: payload.privacyAccepted === true,
    lat: payload.lat,
    latType: getFieldType(payload.lat),
    lng: payload.lng,
    lngType: getFieldType(payload.lng),
    missingRequiredFields,
    forbiddenExtraFields,
    undefinedFields
  };
}

export {
  COLLECTOR_NOMINATION_FIELDS,
  EVIDENCE_RIGHTS_STATUSES,
  FIELD_LIMITS,
  NOMINATION_EVIDENCE_ALLOWED_CONTENT_TYPES,
  NOMINATION_EVIDENCE_MAX_FILE_SIZE,
  NOMINATION_EVIDENCE_STORAGE_ROOT,
  NOMINATION_PRIVATE_EVIDENCE_VISIBILITY,
  NOMINATION_CREATE_ALLOWED_FIELDS,
  PUBLIC_DISALLOWED_NOMINATION_FIELDS,
  PUBLIC_NOMINATION_FIELDS,
  REQUIRED_NOMINATION_CREATE_FIELDS,
  REQUIRED_TEXT_FIELDS,
  SUBMISSION_ROLES,
  UPLOADED_EVIDENCE_FIELDS,
  buildNominationDebugSummary,
  buildNominationDraftFromFormValues,
  buildNominationOwnershipMetadata,
  buildSubmittedNominationPayload,
  getInitialNominationStatus,
  getNominationValidationErrors,
  normalizeNominationCoordinates,
  normalizeNominationCriteria,
  normalizeNominationTextFields,
  sanitizePublicNominationPayload,
  stripPublicDisallowedNominationFields,
  validateNominationAgreements,
  validateNominationEvidenceFields,
  validateNominationRequiredFields
};
