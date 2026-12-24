"use client";

import { FormEvent, useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { api, FormMessage, Panel } from "../lib/api";

type Branch = {
  id: string;
  name: string;
  address: string | null;
  contact_phone: string | null;
  timezone: string;
  currency: string;
  is_active: boolean;
  trial_started_at: string | null;
  trial_ends_at: string | null;
};
type Staff = {
  displayName: string;
  memberships: {
    businessId: string;
    role: string;
    branchIds: string[];
    status: string;
  }[];
};
type Business = { id: string; name: string };

export default function BusinessPage() {
  const router = useRouter();
  const [staff, setStaff] = useState<Staff | null>(null);
  const [businessId, setBusinessId] = useState("");
  const [branches, setBranches] = useState<Branch[]>([]);
  const [businesses, setBusinesses] = useState<Business[]>([]);
  const [businessName, setBusinessName] = useState("");
  const [error, setError] = useState("");
  const [success, setSuccess] = useState("");
  async function load(id: string) {
    const me = await api<{ staff: Staff }>("/auth/me");
    setStaff(me.staff);
    const ids = [
      ...new Set(
        me.staff.memberships
          .filter((membership) => membership.status === "ACTIVE")
          .map((membership) => membership.businessId),
      ),
    ];
    const available = await Promise.all(
      ids.map((businessId) => api<Business>(`/businesses/${businessId}`)),
    );
    setBusinesses(available);
    const current = available.find((business) => business.id === id);
    if (current) setBusinessName(current.name);
    const rows = await api<Branch[]>(`/businesses/${id}/branches`);
    setBranches(rows);
  }
  async function saveBusiness(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    try {
      const business = await api<Business>(`/businesses/${businessId}`, {
        method: "PATCH",
        body: JSON.stringify({ name: businessName }),
      });
      setBusinessName(business.name);
      setSuccess("Business name updated.");
      await load(businessId);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update business",
      );
    }
  }
  useEffect(() => {
    const id = sessionStorage.getItem("sq_business_id");
    if (!id) {
      router.replace("/login");
      return;
    }
    setBusinessId(id);
    load(id).catch((cause) =>
      setError(
        cause instanceof Error ? cause.message : "Could not load business",
      ),
    );
  }, [router]);
  async function branchSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    try {
      await api(`/businesses/${businessId}/branches`, {
        method: "POST",
        body: JSON.stringify(data),
      });
      setSuccess("Branch created.");
      form.reset();
      await load(businessId);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not create branch",
      );
    }
  }
  async function inviteSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError("");
    setSuccess("");
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    const branchId = String(data.branchId);
    delete data.branchId;
    try {
      await api(`/businesses/${businessId}/branches/${branchId}/invitations`, {
        method: "POST",
        body: JSON.stringify(data),
      });
      setSuccess("Invitation sent.");
      form.reset();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not send invitation",
      );
    }
  }
  async function saveBranch(
    event: FormEvent<HTMLFormElement>,
    branchId: string,
  ) {
    event.preventDefault();
    setError("");
    setSuccess("");
    const formData = Object.fromEntries(new FormData(event.currentTarget));
    const data = { ...formData, isActive: formData.isActive === "true" };
    try {
      await api(`/businesses/${businessId}/branches/${branchId}`, {
        method: "PATCH",
        body: JSON.stringify(data),
      });
      setSuccess("Branch details updated.");
      await load(businessId);
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not update branch",
      );
    }
  }
  async function rotate() {
    setError("");
    try {
      const result = await api<{ csrfToken: string }>("/auth/rotate-session", {
        method: "POST",
      });
      sessionStorage.setItem("sq_csrf", result.csrfToken);
      setSuccess("Session renewed.");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "Could not renew session",
      );
    }
  }
  async function logout() {
    try {
      await api("/auth/logout", { method: "POST" });
    } finally {
      sessionStorage.removeItem("sq_csrf");
      router.push("/login");
    }
  }
  const role = staff?.memberships.find(
    (m) => m.businessId === businessId,
  )?.role;
  return (
    <main className="shell">
      <header>
        <Link href="/">SmartQueue Ethiopia</Link>
        <nav>
          <button
            type="button"
            className="secondary"
            onClick={() => void rotate()}
          >
            Renew session
          </button>
          <button
            type="button"
            className="secondary"
            onClick={() => void logout()}
          >
            Sign out
          </button>
        </nav>
      </header>
      <h1>Business and branches</h1>
      {businesses.length > 1 && (
        <label>
          Business
          <select
            value={businessId}
            onChange={(event) => {
              const id = event.target.value;
              setBusinessId(id);
              sessionStorage.setItem("sq_business_id", id);
              load(id).catch((cause) =>
                setError(
                  cause instanceof Error
                    ? cause.message
                    : "Could not load business",
                ),
              );
            }}
          >
            {businesses.map((business) => (
              <option key={business.id} value={business.id}>
                {business.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {staff && (
        <p>
          Signed in as {staff.displayName} · {role ?? "Staff"}
        </p>
      )}
      <FormMessage error={error} success={success} />
      {role === "OWNER" && (
        <Panel title="Business profile">
          <form onSubmit={saveBusiness} className="form-grid">
            <label>
              Business name
              <input
                value={businessName}
                onChange={(event) => setBusinessName(event.target.value)}
                required
                minLength={2}
                maxLength={160}
              />
            </label>
            <button type="submit">Save business</button>
          </form>
        </Panel>
      )}
      {role === "OWNER" && (
        <Panel title="Create branch">
          <form onSubmit={branchSubmit} className="form-grid">
            <label>
              Branch name
              <input name="name" required minLength={2} maxLength={160} />
            </label>
            <label>
              Written address
              <input name="address" maxLength={500} />
            </label>
            <label>
              Contact phone
              <input name="contactPhone" maxLength={40} />
            </label>
            <button type="submit">Create branch</button>
          </form>
        </Panel>
      )}
      <Panel title="Assigned branches">
        {branches.length === 0 ? (
          <p>No branches are assigned to this business yet.</p>
        ) : (
          <ul className="branch-list">
            {branches.map((branch) => (
              <li key={branch.id}>
                <strong>{branch.name}</strong>
                {(role === "OWNER" || role === "MANAGER") && (
                  <p>
                    <Link
                      href={`/business/feedback/${encodeURIComponent(businessId)}/${encodeURIComponent(branch.id)}`}
                    >
                      Review branch feedback
                    </Link>
                  </p>
                )}
                {role === "OWNER" || role === "MANAGER" ? (
                  <form
                    onSubmit={(event) => void saveBranch(event, branch.id)}
                    className="form-grid"
                  >
                    <label>
                      Branch name
                      <input
                        name="name"
                        defaultValue={branch.name}
                        required
                        minLength={2}
                        maxLength={160}
                      />
                    </label>
                    <label>
                      Written address
                      <input
                        name="address"
                        defaultValue={branch.address ?? ""}
                        maxLength={500}
                      />
                    </label>
                    <label>
                      Contact phone
                      <input
                        name="contactPhone"
                        defaultValue={branch.contact_phone ?? ""}
                        maxLength={40}
                      />
                    </label>
                    <label>
                      Timezone
                      <input
                        name="timezone"
                        defaultValue={branch.timezone}
                        maxLength={80}
                        required
                      />
                    </label>
                    <label>
                      Currency
                      <input
                        name="currency"
                        defaultValue={branch.currency}
                        minLength={3}
                        maxLength={3}
                        required
                      />
                    </label>
                    <label>
                      Branch status
                      <select
                        name="isActive"
                        defaultValue={String(branch.is_active)}
                      >
                        <option value="true">Active</option>
                        <option value="false">Inactive</option>
                      </select>
                    </label>
                    <button type="submit">Save branch</button>
                  </form>
                ) : (
                  <span>{branch.address || "Address not set"}</span>
                )}
                <span>
                  {branch.is_active ? "Active" : "Inactive"} · {branch.timezone}{" "}
                  · {branch.currency}
                </span>
                <span>
                  {branch.trial_started_at
                    ? `Trial ends ${new Date(branch.trial_ends_at!).toLocaleDateString()}: started after approval`
                    : "Trial starts after platform approval"}
                </span>
              </li>
            ))}
          </ul>
        )}
      </Panel>
      {branches.length > 0 && (role === "OWNER" || role === "MANAGER") && (
        <Panel title="Invite staff to a branch">
          <p>
            Staff receive an expiring activation link by email. Assign one
            branch role.
          </p>
          <form onSubmit={inviteSubmit} className="form-grid">
            <label>
              Branch
              <select name="branchId" required>
                {branches.map((branch) => (
                  <option key={branch.id} value={branch.id}>
                    {branch.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Email
              <input name="email" type="email" required maxLength={254} />
            </label>
            <label>
              Role
              <select name="role">
                <option value="MANAGER">Manager</option>
                <option value="RECEPTIONIST">Receptionist</option>
                <option value="BARBER">Barber</option>
              </select>
            </label>
            <button type="submit">Send invitation</button>
          </form>
        </Panel>
      )}
    </main>
  );
}
