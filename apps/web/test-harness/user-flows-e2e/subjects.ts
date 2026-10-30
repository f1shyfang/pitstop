export const USER_FLOWS_SUBJECT_COOKIE = "sl_user_flows_subject";

export type UserFlowsSubjectName = "owner" | "member" | "outsider";

export type UserFlowsSubject = Readonly<{
  name: UserFlowsSubjectName;
  clerkUserId: string;
  sessionId: string;
  profile: Readonly<{
    id: string;
    primaryEmailAddressId: string;
    emailAddresses: readonly Readonly<{
      id: string;
      emailAddress: string;
      verification: Readonly<{ status: "verified" }>;
    }>[];
    firstName: "E2E";
    lastName: "Owner" | "Member" | "Outsider";
    imageUrl: "";
  }>;
}>;

const subjects: Readonly<Record<UserFlowsSubjectName, UserFlowsSubject>> = {
  owner: {
    name: "owner",
    clerkUserId: "user_e2e_owner",
    sessionId: "sess_e2e_owner",
    profile: {
      id: "user_e2e_owner",
      primaryEmailAddressId: "email_e2e_owner",
      emailAddresses: [
        {
          id: "email_e2e_owner",
          emailAddress: "owner@slowlane-e2e.invalid",
          verification: { status: "verified" },
        },
      ],
      firstName: "E2E",
      lastName: "Owner",
      imageUrl: "",
    },
  },
  member: {
    name: "member",
    clerkUserId: "user_e2e_member",
    sessionId: "sess_e2e_member",
    profile: {
      id: "user_e2e_member",
      primaryEmailAddressId: "email_e2e_member",
      emailAddresses: [
        {
          id: "email_e2e_member",
          emailAddress: "member@slowlane-e2e.invalid",
          verification: { status: "verified" },
        },
      ],
      firstName: "E2E",
      lastName: "Member",
      imageUrl: "",
    },
  },
  outsider: {
    name: "outsider",
    clerkUserId: "user_e2e_outsider",
    sessionId: "sess_e2e_outsider",
    profile: {
      id: "user_e2e_outsider",
      primaryEmailAddressId: "email_e2e_outsider",
      emailAddresses: [
        {
          id: "email_e2e_outsider",
          emailAddress: "outsider@slowlane-e2e.invalid",
          verification: { status: "verified" },
        },
      ],
      firstName: "E2E",
      lastName: "Outsider",
      imageUrl: "",
    },
  },
};

export function userFlowsSubject(
  cookieValue: string | undefined | null,
): UserFlowsSubject | null {
  if (cookieValue === "owner") return subjects.owner;
  if (cookieValue === "member") return subjects.member;
  if (cookieValue === "outsider") return subjects.outsider;
  return null;
}
