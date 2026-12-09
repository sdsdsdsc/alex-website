import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";

const workspaceRoot = process.cwd();
const tempModuleRoot = await mkdtemp(path.join(os.tmpdir(), "alex-website-phase14b-"));
const tempEngineRoot = path.join(tempModuleRoot, "heritage-engine");

await mkdir(tempEngineRoot, { recursive: true });

for (const moduleName of ["validation", "relationships", "search", "place-photos", "photo-permission", "export", "nominations"]) {
  const sourcePath = path.join(workspaceRoot, "heritage-engine", `${moduleName}.js`);
  const targetPath = path.join(tempEngineRoot, `${moduleName}.mjs`);
  const source = await readFile(sourcePath, "utf8");
  const rewritten = source.replaceAll(/from "\.\/([^"]+)\.js"/g, 'from "./$1.mjs"');
  await writeFile(targetPath, rewritten, "utf8");
}

const nominations = await import(pathToFileURL(path.join(tempEngineRoot, "nominations.mjs")).href);
const validation = await import(pathToFileURL(path.join(tempEngineRoot, "validation.mjs")).href);
const publicExport = await import(pathToFileURL(path.join(tempEngineRoot, "export.mjs")).href);
const placePhotos = await import(pathToFileURL(path.join(tempEngineRoot, "place-photos.mjs")).href);
const photoPermission = await import(pathToFileURL(path.join(tempEngineRoot, "photo-permission.mjs")).href);

const {
  EVIDENCE_RIGHTS_STATUSES,
  NOMINATION_PRIVATE_EVIDENCE_VISIBILITY,
  UPLOADED_EVIDENCE_FIELDS,
  buildNominationDebugSummary,
  buildNominationOwnershipMetadata,
  buildSubmittedNominationPayload,
  normalizeNominationCoordinates,
  sanitizePublicNominationPayload,
  validateNominationAgreements,
  validateNominationEvidenceFields
} = nominations;
const {
  PUBLIC_RECORD_STATUSES,
  UNSAFE_PUBLIC_FIELD_NAMES,
  containsUnsafePublicField,
  stripUnsafePublicFields
} = validation;
const { buildPublicGraph, buildPublicHeritageJsonLd } = publicExport;

function buildValidNominationValues(overrides = {}) {
  return {
    title: "Test Community Place",
    address: "1 Test Street, Pingxiang",
    area: "Test Area",
    lat: "27.720570019360082",
    lng: "114.15617044085226",
    assetType: "Public space",
    period: "c. 1900",
    description: "A test place used only for nomination helper validation.",
    localSignificanceSummary: "A locally valued test place.",
    heritageCriteria: ["Historic interest", "Rarity"],
    criteriaExplanation: "The place has local memory and rarity value.",
    condition: undefined,
    communityUse: undefined,
    sourceReference: undefined,
    evidenceImageUrl: "",
    evidenceImageCaption: "",
    evidenceSourceCredit: "",
    evidenceRightsStatus: "",
    evidencePermissionConfirmed: false,
    nominatorDisplayName: "Test Nominator",
    nominatorEmail: "test@example.org",
    organisationName: "",
    submittedOnBehalfOf: "self",
    projectPositionAccepted: true,
    reviewAccepted: true,
    termsAccepted: true,
    privacyAccepted: true,
    publicUsers: { unsafe: true },
    placeNominations: { unsafe: true },
    submittedByUid: "forged-user",
    submitterEmail: "forged@example.org",
    submitterDisplayName: "Forged Name",
    submissionAuthType: "guest",
    adminNotes: "private note",
    adminHistoricInterest: true,
    adminArchitecturalInterest: true,
    adminCommunityValue: true,
    adminConditionRisk: false,
    adminAssessmentSummary: "private assessment",
    reviewHistory: [{ action: "review_saved" }],
    privateReviewData: { hidden: true },
    adminBackupMetadata: { hidden: true },
    promotedPlaceId: "private-place",
    promotedAt: "private-date",
    ...overrides
  };
}

function buildSignedInOwnership(overrides = {}) {
  return buildNominationOwnershipMetadata({
    uid: "public-user-1",
    email: "account@example.org",
    displayName: "Account User",
    ...overrides
  });
}

function assertNoUndefined(value, pathLabel = "root") {
  assert.notStrictEqual(value, undefined, `${pathLabel} should not be undefined`);

  if (Array.isArray(value)) {
    value.forEach((entry, index) => assertNoUndefined(entry, `${pathLabel}[${index}]`));
    return;
  }

  if (!value || typeof value !== "object") {
    return;
  }

  Object.entries(value).forEach(([key, entry]) => {
    assertNoUndefined(entry, `${pathLabel}.${key}`);
  });
}

function buildSubmittedEvidencePayload(overrides = {}, ownershipOverrides = {}) {
  return buildSubmittedNominationPayload(buildValidNominationValues({
    evidenceImageUrl: "https://example.org/photo.jpg",
    evidenceImageCaption: "Front view",
    evidenceSourceCredit: "Photo by nominator",
    evidenceRightsStatus: "public-web-reference",
    evidencePermissionConfirmed: true,
    ...overrides
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata: buildSignedInOwnership(ownershipOverrides)
  });
}

function buildSubmittedUploadedEvidencePayload(overrides = {}, ownershipOverrides = {}) {
  return buildSubmittedNominationPayload(buildValidNominationValues({
    evidenceImageCaption: "South elevation",
    evidenceSourceCredit: "Photo by nominator",
    evidenceRightsStatus: "permission-granted",
    evidencePermissionConfirmed: true,
    evidenceStoragePath: "nomination-evidence/public-user-1/draft-001/photo-001.webp",
    evidenceFileName: "photo-001.webp",
    evidenceFileContentType: "image/webp",
    evidenceFileSize: 123456,
    evidenceUploadedAt: "uploaded",
    evidenceUploadedByUid: "public-user-1",
    evidenceVisibility: "nomination-private",
    ...overrides
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata: buildSignedInOwnership(ownershipOverrides)
  });
}

test("builds a valid nomination payload with blank optional evidence fields", () => {
  const ownershipMetadata = buildSignedInOwnership();

  const payload = buildSubmittedNominationPayload(buildValidNominationValues(), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata
  });

  assert.equal(payload.title, "Test Community Place");
  assert.equal(payload.nominationStatus, "submitted");
  assert.equal(payload.submittedByUid, "public-user-1");
  assert.equal(payload.submitterEmail, "account@example.org");
  assert.equal(payload.submitterDisplayName, "Account User");
  assert.equal(payload.submissionAuthType, "signedIn");
  assert.equal(typeof payload.lat, "number");
  assert.equal(typeof payload.lng, "number");
  assert.equal(payload.lat, 27.720570019360082);
  assert.equal(payload.lng, 114.15617044085226);
  assert.equal(payload.period, "c. 1900");
  assert.equal("evidenceImageUrl" in payload, false);
  assert.equal("evidenceImageCaption" in payload, false);
  assert.equal("evidenceSourceCredit" in payload, false);
  assert.equal("evidenceRightsStatus" in payload, false);
  assert.equal("evidencePermissionConfirmed" in payload, false);
  assert.equal("evidenceVisibility" in payload, false);
  assert.equal("condition" in payload, false);
  assert.equal("communityUse" in payload, false);
  assert.equal("sourceReference" in payload, false);

  [
    "publicUsers",
    "placeNominations",
    "adminNotes",
    "adminHistoricInterest",
    "adminArchitecturalInterest",
    "adminCommunityValue",
    "adminConditionRisk",
    "adminAssessmentSummary",
    "reviewHistory",
    "privateReviewData",
    "adminBackupMetadata",
    "promotedPlaceId",
    "promotedAt"
  ].forEach((fieldName) => {
    assert.equal(Object.prototype.hasOwnProperty.call(payload, fieldName), false, `${fieldName} should be stripped`);
  });

  assertNoUndefined(payload);
});

test("treats period as bounded optional nomination text", () => {
  const ownershipMetadata = buildSignedInOwnership();
  const withHistoricPeriod = buildSubmittedNominationPayload(buildValidNominationValues({
    period: "  Late 19th century  "
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata
  });
  const withoutPeriod = buildSubmittedNominationPayload(buildValidNominationValues({ period: "   " }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata
  });

  assert.equal(withHistoricPeriod.period, "Late 19th century");
  assert.equal(Object.prototype.hasOwnProperty.call(withoutPeriod, "period"), false);
  assert.throws(
    () => buildSubmittedNominationPayload(buildValidNominationValues({ period: "x".repeat(161) }), {
      createdAt: "created",
      updatedAt: "updated",
      submittedAt: "submitted",
      ownershipMetadata
    }),
    /period is too long/
  );
});

test("builds the stabilized normal evidence metadata payload shape", () => {
  const payload = buildSubmittedEvidencePayload({
    evidenceRightsStatus: "own-work",
    submitterEmail: undefined,
    submissionAuthType: undefined
  }, {
    uid: "public-user-2",
    email: "owner@example.org",
    submissionAuthType: "signedIn"
  });

  assert.equal(payload.evidenceImageUrl, "https://example.org/photo.jpg");
  assert.equal(payload.evidenceSourceCredit, "Photo by nominator");
  assert.equal(payload.evidenceRightsStatus, "own-work");
  assert.equal(payload.evidencePermissionConfirmed, true);
  assert.equal(typeof payload.evidencePermissionConfirmed, "boolean");
  assert.equal(payload.evidenceVisibility, NOMINATION_PRIVATE_EVIDENCE_VISIBILITY);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "evidenceImageCaption"), false);
  assert.equal(payload.submittedByUid, "public-user-2");
  assert.equal(payload.submitterEmail, "owner@example.org");
  assert.equal(payload.submissionAuthType, "signedIn");
  assertNoUndefined(payload);
});

test("omits evidence caption when rights metadata is included", () => {
  const payload = buildSubmittedEvidencePayload({
    evidenceImageCaption: "Front view kept in form only"
  });

  assert.equal(payload.evidenceImageUrl, "https://example.org/photo.jpg");
  assert.equal(payload.evidenceRightsStatus, "public-web-reference");
  assert.equal(payload.evidencePermissionConfirmed, true);
  assert.equal(payload.evidenceVisibility, NOMINATION_PRIVATE_EVIDENCE_VISIBILITY);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "evidenceImageCaption"), false);
  assertNoUndefined(payload);
});

test("builds an evidence-url payload without blank caption or source-credit fields", () => {
  const payload = buildSubmittedEvidencePayload({
    evidenceImageCaption: "",
    evidenceSourceCredit: ""
  });

  assert.equal(payload.evidenceImageUrl, "https://example.org/photo.jpg");
  assert.equal(payload.evidencePermissionConfirmed, true);
  assert.equal(payload.evidenceRightsStatus, "public-web-reference");
  assert.equal(payload.evidenceVisibility, NOMINATION_PRIVATE_EVIDENCE_VISIBILITY);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "evidenceImageCaption"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(payload, "evidenceSourceCredit"), false);
  assertNoUndefined(payload);
});

test("builds a private uploaded evidence metadata payload", () => {
  const payload = buildSubmittedUploadedEvidencePayload();

  assert.equal(payload.evidenceStoragePath, "nomination-evidence/public-user-1/draft-001/photo-001.webp");
  assert.equal(payload.evidenceFileName, "photo-001.webp");
  assert.equal(payload.evidenceFileContentType, "image/webp");
  assert.equal(payload.evidenceFileSize, 123456);
  assert.equal(payload.evidenceUploadedAt, "uploaded");
  assert.equal(payload.evidenceUploadedByUid, "public-user-1");
  assert.equal(payload.evidenceImageCaption, "South elevation");
  assert.equal(payload.evidenceSourceCredit, "Photo by nominator");
  assert.equal(payload.evidenceRightsStatus, "permission-granted");
  assert.equal(payload.evidencePermissionConfirmed, true);
  assert.equal(payload.evidenceVisibility, NOMINATION_PRIVATE_EVIDENCE_VISIBILITY);
  assertNoUndefined(payload);
});

test("preserves uploaded evidence timestamp sentinel objects", () => {
  class TimestampSentinel {
    constructor() {
      this._methodName = "serverTimestamp";
    }
  }

  const uploadedAt = new TimestampSentinel();
  const payload = buildSubmittedUploadedEvidencePayload({
    evidenceUploadedAt: uploadedAt
  });

  assert.equal(payload.evidenceUploadedAt, uploadedAt);
  assert.equal(payload.evidenceUploadedAt._methodName, "serverTimestamp");
});

test("rejects forged or unsafe uploaded evidence metadata", () => {
  assert.throws(() => {
    buildSubmittedUploadedEvidencePayload({
      evidenceStoragePath: "nomination-evidence/another-user/draft-001/photo-001.webp",
      evidenceUploadedByUid: "another-user"
    });
  }, /Uploaded evidence submitter must match the signed-in account\./);

  assert.throws(() => {
    buildSubmittedUploadedEvidencePayload({
      evidenceFileContentType: "application/pdf"
    });
  }, /Uploaded evidence file type must be jpeg, png, webp, or gif\./);

  assert.throws(() => {
    buildSubmittedUploadedEvidencePayload({
      evidenceFileSize: 6 * 1024 * 1024
    });
  }, /Uploaded evidence file size is invalid\./);

  assert.throws(() => {
    buildSubmittedUploadedEvidencePayload({
      evidenceVisibility: "public"
    });
  }, /Uploaded evidence must stay private for nomination review\./);
});

test("nomination debug summary reports clean evidence payload keys and field types", () => {
  const payload = buildSubmittedEvidencePayload({
    evidenceImageCaption: "Phase 16D test caption",
    evidenceSourceCredit: "Phase 16D test source"
  }, {
    uid: "public-user-phase-16d",
    email: "alex.home@gmail.com"
  });

  const debug = buildNominationDebugSummary(payload);

  assert.deepEqual(debug.missingRequiredFields, []);
  assert.deepEqual(debug.forbiddenExtraFields, []);
  assert.deepEqual(debug.undefinedFields, []);
  assert.equal(debug.evidence.evidenceImageUrl, "https://example.org/photo.jpg");
  assert.equal(debug.evidence.evidenceImageCaption, undefined);
  assert.equal(debug.evidence.evidenceSourceCredit, "Phase 16D test source");
  assert.equal(debug.evidence.evidenceRightsStatus, "public-web-reference");
  assert.equal(debug.evidence.evidencePermissionConfirmed, true);
  assert.equal(debug.evidence.evidenceVisibility, NOMINATION_PRIVATE_EVIDENCE_VISIBILITY);
  assert.equal(debug.submittedByUidPresent, true);
  assert.equal(debug.submittedByUidRedacted, "publ...-16d");
  assert.equal(debug.submitterEmail, "alex.home@gmail.com");
  assert.equal(debug.latType, "number");
  assert.equal(debug.lngType, "number");
});

test("nomination debug summary detects forbidden extras and missing required fields", () => {
  const validPayload = buildSubmittedNominationPayload(buildValidNominationValues(), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata: buildSignedInOwnership()
  });

  const extraFieldDebug = buildNominationDebugSummary({
    ...validPayload,
    fakeExtraField: "not allowed"
  });
  assert.deepEqual(extraFieldDebug.forbiddenExtraFields, ["fakeExtraField"]);

  const missingRequiredPayload = { ...validPayload };
  delete missingRequiredPayload.title;
  const missingRequiredDebug = buildNominationDebugSummary(missingRequiredPayload);
  assert.deepEqual(missingRequiredDebug.missingRequiredFields, ["title"]);
});

test("final nomination payload sanitization omits undefined entries and blank optional evidence text", () => {
  const sanitized = sanitizePublicNominationPayload({
    title: "Safe title",
    evidenceImageUrl: "https://example.org/photo.jpg",
    evidenceImageCaption: "",
    evidenceSourceCredit: undefined,
    evidenceRightsStatus: "public-web-reference",
    evidencePermissionConfirmed: true,
    evidenceVisibility: "nomination-private",
    submittedByUid: "uid-123",
    submitterEmail: "person@example.org",
    submissionAuthType: "signedIn",
    termsAccepted: true,
    privacyAccepted: true,
    nominationStatus: "submitted",
    notAllowed: "drop me"
  });

  assert.deepEqual(Object.keys(sanitized).sort(), [
    "evidenceImageUrl",
    "evidencePermissionConfirmed",
    "evidenceRightsStatus",
    "evidenceVisibility",
    "nominationStatus",
    "privacyAccepted",
    "submissionAuthType",
    "submittedByUid",
    "submitterEmail",
    "termsAccepted",
    "title"
  ]);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, "evidenceImageCaption"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, "evidenceSourceCredit"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(sanitized, "notAllowed"), false);
  assertNoUndefined(sanitized);
});

test("rejects invalid evidence URLs at the helper layer", () => {
  assert(validateNominationEvidenceFields({
    evidenceImageUrl: "http://example.org/photo.jpg",
    evidenceRightsStatus: "own-work",
    evidencePermissionConfirmed: true
  }).includes("Evidence image URL must begin with https://."));

  assert(validateNominationEvidenceFields({
    evidenceImageUrl: "definitely-not-a-url",
    evidenceRightsStatus: "own-work",
    evidencePermissionConfirmed: true
  }).includes("Evidence image URL must begin with https://."));

  assert.throws(() => {
    buildSubmittedNominationPayload(buildValidNominationValues({
      evidenceImageUrl: "http://example.org/photo.jpg",
      evidenceRightsStatus: "own-work",
      evidencePermissionConfirmed: true
    }), {
      createdAt: "created",
      updatedAt: "updated",
      submittedAt: "submitted",
      ownershipMetadata: buildSignedInOwnership()
    });
  }, /Evidence image URL must begin with https:\/\//);
});

test("keeps nominator and signed-in submitter identity separate", () => {
  const ownershipMetadata = buildSignedInOwnership({
    uid: "auth-user-9",
    email: "signed-in@example.org",
    displayName: "Signed In User"
  });

  const payload = buildSubmittedNominationPayload(buildValidNominationValues({
    nominatorEmail: "nominator@example.org",
    nominatorDisplayName: "Different Nominator"
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata
  });

  assert.equal(payload.submittedByUid, "auth-user-9");
  assert.equal(payload.submitterEmail, "signed-in@example.org");
  assert.equal(payload.submitterDisplayName, "Signed In User");
  assert.equal(payload.submissionAuthType, "signedIn");
  assert.equal(payload.nominatorEmail, "nominator@example.org");
  assert.notEqual(payload.nominatorEmail, payload.submitterEmail);
  assertNoUndefined(payload);
});

test("ownership helper shapes signed-in metadata and rejects non-signed-in input", () => {
  const ownership = buildSignedInOwnership();

  assert.equal(ownership.submittedByUid, "public-user-1");
  assert.equal(ownership.submitterEmail, "account@example.org");
  assert.equal(ownership.submitterDisplayName, "Account User");
  assert.equal(ownership.submissionAuthType, "signedIn");

  assert.throws(() => buildNominationOwnershipMetadata({ email: "missing-uid@example.org" }), /Please sign in/);
  assert.throws(() => buildNominationOwnershipMetadata({ uid: "missing-email" }), /Please sign in/);
  assert.throws(() => buildNominationOwnershipMetadata({
    uid: "public-user-1",
    email: "account@example.org",
    submissionAuthType: "guest"
  }), /Please sign in/);
});

test("helper layer does not validate auth/payload UID-email mismatch because Firestore rules own that boundary", () => {
  const payload = buildSubmittedNominationPayload(buildValidNominationValues({
    submittedByUid: "forged-user",
    submitterEmail: "forged@example.org"
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata: buildSignedInOwnership({
      uid: "actual-auth-user",
      email: "actual-auth@example.org"
    })
  });

  assert.equal(payload.submittedByUid, "actual-auth-user");
  assert.equal(payload.submitterEmail, "actual-auth@example.org");
  assert.equal(payload.submissionAuthType, "signedIn");
});

test("normalizes coordinates to numbers and omits blank coordinates from the submitted payload", () => {
  const coordinates = normalizeNominationCoordinates({
    lat: " 27.720570019360082 ",
    lng: "114.15617044085226"
  });

  assert.equal(typeof coordinates.lat, "number");
  assert.equal(typeof coordinates.lng, "number");
  assert.equal(coordinates.lat, 27.720570019360082);
  assert.equal(coordinates.lng, 114.15617044085226);

  const blankCoordinates = normalizeNominationCoordinates({
    lat: "",
    lng: ""
  });

  assert.equal(blankCoordinates.lat, null);
  assert.equal(blankCoordinates.lng, null);

  const payload = buildSubmittedNominationPayload(buildValidNominationValues({
    lat: "",
    lng: ""
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata: buildSignedInOwnership()
  });

  assert.equal("lat" in payload, false);
  assert.equal("lng" in payload, false);
  assertNoUndefined(payload);
});

test("rejects invalid coordinates instead of coercing them into misleading payload numbers", () => {
  assert.throws(() => normalizeNominationCoordinates({ lat: "north", lng: "114.15617044085226" }), /Enter a valid latitude/);
  assert.throws(() => normalizeNominationCoordinates({ lat: "27.720570019360082", lng: "east" }), /Enter a valid longitude/);
  assert.throws(() => normalizeNominationCoordinates({ lat: "91", lng: "114.15617044085226" }), /Enter a valid latitude/);
  assert.throws(() => normalizeNominationCoordinates({ lat: "27.720570019360082", lng: "181" }), /Enter a valid longitude/);
});

test("requires terms and privacy acknowledgements for submitted payloads", () => {
  assert.deepEqual(validateNominationAgreements(buildValidNominationValues()), []);
  assert(validateNominationAgreements(buildValidNominationValues({ termsAccepted: false })).includes("Accept all required terms and privacy acknowledgements."));
  assert(validateNominationAgreements(buildValidNominationValues({ privacyAccepted: false })).includes("Accept all required terms and privacy acknowledgements."));
  assert(validateNominationAgreements(buildValidNominationValues({ projectPositionAccepted: false })).includes("Accept all required terms and privacy acknowledgements."));
  assert(validateNominationAgreements(buildValidNominationValues({ reviewAccepted: false })).includes("Accept all required terms and privacy acknowledgements."));

  assert.throws(() => {
    buildSubmittedNominationPayload(buildValidNominationValues({ termsAccepted: false }), {
      createdAt: "created",
      updatedAt: "updated",
      submittedAt: "submitted",
      ownershipMetadata: buildSignedInOwnership()
    });
  }, /Accept all required terms and privacy acknowledgements\./);
});

test("strips user-submitted private and admin fields recursively before building the Firestore payload", () => {
  const payload = buildSubmittedNominationPayload(buildValidNominationValues({
    privateReviewData: {
      adminNotes: "nested private note",
      promotedAt: "private-date"
    },
    adminBackupMetadata: {
      submitterEmail: "hidden@example.org"
    }
  }), {
    createdAt: "created",
    updatedAt: "updated",
    submittedAt: "submitted",
    ownershipMetadata: buildSignedInOwnership()
  });

  const serialized = JSON.stringify(payload);

  [
    "adminNotes",
    "adminAssessmentSummary",
    "reviewHistory",
    "promotedPlaceId",
    "promotedAt",
    "privateReviewData",
    "adminBackupMetadata"
  ].forEach((fieldName) => {
    assert.equal(Object.prototype.hasOwnProperty.call(payload, fieldName), false, `${fieldName} should not survive payload shaping`);
    assert.doesNotMatch(serialized, new RegExp(fieldName));
  });

  assertNoUndefined(payload);
});

test("public validation and export helpers recursively strip unsafe private fields", () => {
  const unsafeObject = {
    title: "Public title",
    publicUsers: [{ email: "hidden@example.org" }],
    nested: {
      adminNotes: "private note",
      privateReviewData: {
        submitterEmail: "account@example.org",
        promotedAt: "2026-06-22T00:00:00Z"
      },
      safeValue: "public value"
    },
    reviewHistory: [{ action: "review_saved" }],
    nominatorEmail: "private@example.com",
    submittedByUid: "public-user-1",
    submitterEmail: "account@example.com",
    submitterDisplayName: "Account User",
    submissionAuthType: "signedIn",
    evidenceImageUrl: "https://example.org/private-evidence.jpg",
    evidenceImageCaption: "Private evidence caption",
    evidenceSourceCredit: "Private evidence credit",
    evidenceRightsStatus: "permission-granted",
    evidencePermissionConfirmed: true,
    evidenceVisibility: "nomination-private",
    evidenceStoragePath: "nomination-evidence/public-user-1/draft-001/photo-001.webp",
    evidenceFileName: "photo-001.webp",
    evidenceFileContentType: "image/webp",
    evidenceFileSize: 123456,
    evidenceUploadedAt: "uploaded",
    evidenceUploadedByUid: "public-user-1",
    adminHistoricInterest: true,
    adminArchitecturalInterest: true,
    adminCommunityValue: true,
    adminConditionRisk: false,
    adminAssessmentSummary: "private assessment",
    adminBackupMetadata: { exportedAt: "private" },
    placeNominations: "private collection name",
    promotedPlaceId: "alpha-square",
    promotedAt: "2026-06-22T00:00:00Z"
  };

  const stripped = stripUnsafePublicFields(unsafeObject);
  const exportPayload = buildPublicHeritageJsonLd(buildPublicGraph([
    {
      id: "alpha-square",
      collectionName: "communityPlaces",
      data: {
        title: "Alpha Square",
        description: "Public description",
        jsonld: unsafeObject
      }
    }
  ]));

  const strippedSerialized = JSON.stringify(stripped);
  const exportSerialized = JSON.stringify(exportPayload);

  assert.equal(containsUnsafePublicField(unsafeObject), true);
  assert.equal(containsUnsafePublicField(stripped), false);
  assert.equal(containsUnsafePublicField(exportPayload), false);
  assert.equal(stripped.nested.safeValue, "public value");

  [
    "evidenceImageUrl",
    "evidenceImageCaption",
    "evidenceSourceCredit",
    "evidenceRightsStatus",
    "evidencePermissionConfirmed",
    "evidenceVisibility",
    ...UPLOADED_EVIDENCE_FIELDS,
    "submittedByUid",
    "submitterEmail",
    "submitterDisplayName",
    "submissionAuthType",
    "nominatorEmail",
    "adminNotes",
    "adminHistoricInterest",
    "adminArchitecturalInterest",
    "adminCommunityValue",
    "adminConditionRisk",
    "adminAssessmentSummary",
    "reviewHistory"
  ].forEach((fieldName) => {
    assert.doesNotMatch(strippedSerialized, new RegExp(fieldName));
    assert.doesNotMatch(exportSerialized, new RegExp(fieldName));
  });

  [
    "placeNominations",
    "publicUsers",
    "private@example.com",
    "account@example.com",
    "Private evidence caption",
    "Private evidence credit",
    "private assessment",
    "private collection name"
  ].forEach((privateValue) => {
    assert.doesNotMatch(exportSerialized, new RegExp(privateValue.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  });
});

test("public export applies the shared Community Heritage publication rule", () => {
  const graph = buildPublicGraph([
    { id: "published-place", collectionName: "communityPlaces", data: { title: "Published Place", recordStatus: "published" } },
    { id: "legacy-place", collectionName: "communityPlaces", data: { title: "Legacy Public Place" } },
    { id: "draft-place", collectionName: "communityPlaces", data: { title: "Draft Place", recordStatus: "draft" } },
    { id: "review-place", collectionName: "communityPlaces", data: { title: "Review Place", recordStatus: "under review" } },
    { id: "archived-place", collectionName: "communityPlaces", data: { title: "Archived Place", recordStatus: "archived" } },
    {
      id: "history-story",
      collectionName: "history",
      data: {
        title: "Published History",
        relatedPlaces: [
          { collection: "communityPlaces", id: "published-place", title: "Published Place" },
          { collection: "communityPlaces", id: "draft-place", title: "Draft Place" }
        ]
      }
    }
  ]);

  assert.deepEqual(
    graph.map((node) => node["@id"]),
    [
      "place.html?id=published-place",
      "place.html?id=legacy-place",
      "article.html?id=history-story&type=history"
    ]
  );
  assert.deepEqual(
    PUBLIC_RECORD_STATUSES,
    ["draft", "under review", "published", "archived"]
  );
  assert.match(JSON.stringify(graph), /Published Place/);
  assert.doesNotMatch(JSON.stringify(graph), /Draft Place/);
});

test.todo("public export should recursively strip export-only nested fields like privateReviewData, adminBackupMetadata, promotedPlaceId, and promotedAt when stored JSON-LD contains them under non-blocklisted parent keys");

test("unsafe public field list covers the Phase 14B regression boundary", () => {
  [
    "placeNominations",
    "publicUsers",
    "evidenceImageUrl",
    "evidenceImageCaption",
    "evidenceSourceCredit",
    "evidenceRightsStatus",
    "evidencePermissionConfirmed",
    "evidenceVisibility",
    ...UPLOADED_EVIDENCE_FIELDS,
    "submittedByUid",
    "submitterEmail",
    "submitterDisplayName",
    "submissionAuthType",
    "nominatorEmail",
    "adminNotes",
    "adminHistoricInterest",
    "adminArchitecturalInterest",
    "adminCommunityValue",
    "adminConditionRisk",
    "adminAssessmentSummary",
    "reviewHistory"
  ].forEach((fieldName) => {
    assert(UNSAFE_PUBLIC_FIELD_NAMES.includes(fieldName), `${fieldName} should stay on the unsafe public field list`);
  });
});

test("evidence rights statuses stay aligned with payload validation coverage", () => {
  [
    "own-work",
    "permission-granted",
    "public-domain-or-open-license",
    "public-web-reference",
    "unknown-needs-review"
  ].forEach((status) => {
    assert(EVIDENCE_RIGHTS_STATUSES.includes(status), `${status} should remain an allowed evidence rights status`);
  });
});

// ---- HPR #06H: photograph publication ----

const PHOTO_ID = "11111111-2222-4333-8444-555555555555";
const PHOTO_URL = `https://firebasestorage.googleapis.com/v0/b/demo.appspot.com/o/place-photos%2Fold-hall%2F${PHOTO_ID}.jpg?alt=media`;

function buildUploadedWithChoice(overrides = {}) {
  return buildSubmittedNominationPayload(buildValidNominationValues({
    evidenceRightsStatus: "own-work",
    evidencePermissionConfirmed: true,
    evidenceStoragePath: "nomination-evidence/public-user-1/draft-001/photo-001.jpg",
    evidenceFileName: "photo-001.jpg",
    evidenceFileContentType: "image/jpeg",
    evidenceFileSize: 1234,
    evidenceUploadedAt: "uploaded",
    evidenceUploadedByUid: "public-user-1",
    ...overrides
  }), {
    createdAt: "created", updatedAt: "updated", submittedAt: "submitted", photoPublicationUpdatedAt: "now",
    ownershipMetadata: buildSignedInOwnership()
  });
}

test("photo publication is off unless the contributor ticks the box", () => {
  const off = buildUploadedWithChoice();
  assert.equal(off.photoPublication, "not-allowed");
  assert.equal(off.photoCredit, undefined);
  assert.equal(off.photoPublicationUpdatedAt, "now");
  const on = buildUploadedWithChoice({ photoPublicationAllowed: true, photoCredit: "  A. Person  " });
  assert.equal(on.photoPublication, "allowed");
  assert.equal(on.photoCredit, "A. Person");
  assert.throws(() => buildUploadedWithChoice({ photoPublicationAllowed: true, evidenceRightsStatus: "unknown-needs-review" }), /published only/);
  assert.throws(() => buildUploadedWithChoice({ photoPublicationAllowed: true, photoCredit: "<b>x</b>" }), /credit/);
  // Without an uploaded photograph nothing is recorded, and ticking the box is an error.
  const noPhoto = buildSubmittedNominationPayload(buildValidNominationValues(), {
    createdAt: "c", updatedAt: "u", submittedAt: "s", photoPublicationUpdatedAt: "now", ownershipMetadata: buildSignedInOwnership()
  });
  assert.equal(noPhoto.photoPublication, undefined);
  assert.throws(() => buildSubmittedNominationPayload(buildValidNominationValues({ photoPublicationAllowed: true }), {
    createdAt: "c", updatedAt: "u", submittedAt: "s", photoPublicationUpdatedAt: "now", ownershipMetadata: buildSignedInOwnership()
  }), /Upload a photograph/);
});

test("permission can be given later and withdrawn", () => {
  const nomination = { evidenceStoragePath: "nomination-evidence/u/d/p.jpg", evidenceRightsStatus: "unknown-needs-review" };
  assert.match(photoPermission.buildAllowUpdate(nomination, { credit: "A" }, "t").error, /Choose/);
  const { update } = photoPermission.buildAllowUpdate(nomination, { rightsStatus: "own-work", credit: "" }, "t");
  assert.deepEqual(update, { photoPublication: "allowed", photoCredit: null, photoPublicationUpdatedAt: "t", evidenceRightsStatus: "own-work" });
  const kept = photoPermission.buildAllowUpdate({ ...nomination, evidenceRightsStatus: "permission-granted" }, { credit: "B" }, "t").update;
  assert.equal(kept.evidenceRightsStatus, undefined, "an already publishable status is not rewritten");
  assert.match(photoPermission.buildAllowUpdate({}, {}, "t").error, /no uploaded/);
  assert.deepEqual(photoPermission.buildWithdrawUpdate("t"), { photoPublication: "withdrawn", photoPublicationUpdatedAt: "t" });
  assert.equal(photoPermission.photoPublicationState({}), "not-asked");
  assert.equal(photoPermission.photoPublicationState({ photoPublication: "allowed" }), "allowed");
});

test("only the places service's own addresses are shown as place photographs", () => {
  const cover = { id: PHOTO_ID, url: PHOTO_URL, width: 1200, height: 900, caption: "Front", credit: "A. Person", rightsStatus: "own-work" };
  assert.equal(placePhotos.getCoverPhoto({ coverPhoto: cover }).credit, "A. Person");
  for (const url of ["https://evil.example/x.jpg", PHOTO_URL.replace("alt=media", "alt=media&token=x"),
    PHOTO_URL.replace("place-photos", "nomination-evidence"), `javascript:alert(1)`]) {
    assert.equal(placePhotos.getCoverPhoto({ coverPhoto: { ...cover, url } }), null, url);
  }
  const safe = (value) => (String(value).startsWith("https://") ? value : "");
  assert.equal(placePhotos.getPlaceImage({ coverPhoto: cover, imageUrl: "https://example.org/old.jpg" }, safe).kind, "cover");
  assert.equal(placePhotos.getPlaceImage({ imageUrl: "https://example.org/old.jpg" }, safe).url, "https://example.org/old.jpg");
  assert.equal(placePhotos.getPlaceImage({}, safe), null);
  const other = "99999999-2222-4333-8444-555555555555";
  const ordered = placePhotos.orderPublicPhotos([
    { ...cover, id: PHOTO_ID }, { ...cover, id: other, url: PHOTO_URL.replace(PHOTO_ID, other) }, { ...cover, id: "stray" }
  ], [other, PHOTO_ID]);
  assert.deepEqual(ordered.map(({ id }) => id), [other, PHOTO_ID]);
});

test("the open-data export uses the published cover photograph", () => {
  const place = { title: "Old hall", recordStatus: "published", lat: 27.6, lng: 113.8, imageUrl: "https://example.org/old.jpg",
    coverPhoto: { id: PHOTO_ID, url: PHOTO_URL, width: 1, height: 1, caption: "", credit: "A", rightsStatus: "own-work" } };
  const node = publicExport.buildPlaceJsonLdNode("old-hall", place);
  assert.equal(node["schema:image"], PHOTO_URL);
  assert.equal(JSON.stringify(node).includes("nomination-evidence"), false);
});
