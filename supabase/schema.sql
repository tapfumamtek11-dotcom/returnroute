-- ReturnRoute PostgreSQL Schema & Least-Privilege RLS Policies for Supabase
-- Run in Supabase SQL Editor.

create extension if not exists "pgcrypto";

create table if not exists public.app_users (
  id text primary key,
  name text not null,
  email text unique not null,
  password_hash text not null,
  role text not null check (role in ('sender', 'operator')),
  created_at timestamptz not null default now()
);

alter table public.app_users enable row level security;

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  role text not null check (role in ('sender', 'operator')),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.trips (
  id text primary key,
  operator_id text references public.app_users(id) on delete set null,
  operator_name text not null,
  origin text not null,
  destination text not null,
  stops text[] not null default '{}',
  departure_date date not null,
  departure_window text not null,
  vehicle_type text not null,
  vehicle_label text not null,
  available_capacity_kg numeric(8,2) not null check (available_capacity_kg >= 0),
  cargo_restrictions text not null default '',
  indicative_price_usd numeric(8,2) not null check (indicative_price_usd >= 0),
  status text not null default 'open' check (status in ('open', 'closed', 'completed')),
  is_demo boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists public.delivery_requests (
  id text primary key,
  public_ref text,
  trip_id text not null references public.trips(id) on delete cascade,
  sender_id text references public.app_users(id) on delete set null,
  pickup_town text not null,
  destination_town text not null,
  pickup_area text not null default '',
  destination_area text not null default '',
  description text not null,
  category text not null,
  weight_kg numeric(8,2),
  dimensions text default '',
  deadline date,
  handling_needs text[] not null default '{}',
  photo_object_path text,
  assessment_badge text not null,
  assessment_summary jsonb,
  sender_confirmed_assessment boolean not null default false,
  indicative_estimate_usd numeric(8,2),
  handover_note text not null default '',
  status text not null default 'requested' check (status in ('requested', 'accepted', 'in_transit', 'delivered', 'cancelled')),
  is_demo boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.concern_reports (
  id text primary key,
  reporter_id text references public.app_users(id) on delete set null,
  target_type text not null check (target_type in ('trip', 'request', 'general')),
  target_id text default '',
  reason text not null,
  details text not null,
  status text not null default 'logged_for_review',
  created_at timestamptz not null default now()
);

create index if not exists idx_trips_status_departure on public.trips(status, departure_date);
create index if not exists idx_trips_operator_id on public.trips(operator_id);
create index if not exists idx_requests_trip_id on public.delivery_requests(trip_id);
create index if not exists idx_requests_sender_id on public.delivery_requests(sender_id);
create index if not exists idx_requests_status on public.delivery_requests(status);

-- Enable Row Level Security on all tables
alter table public.profiles enable row level security;
alter table public.trips enable row level security;
alter table public.delivery_requests enable row level security;
alter table public.concern_reports enable row level security;

-- Profiles: users can read/update only their own profile
create policy "profiles_select_own" on public.profiles
  for select using (auth.uid() = id);
create policy "profiles_update_own" on public.profiles
  for update using (auth.uid() = id);

-- Trips: open trips are readable publicly; only owning operator can insert/update
create policy "trips_select_open" on public.trips
  for select using (status = 'open' or auth.uid()::text = operator_id);
create policy "trips_insert_operator" on public.trips
  for insert with check (auth.uid()::text = operator_id);
create policy "trips_update_operator" on public.trips
  for update using (auth.uid()::text = operator_id);

-- Delivery Requests: only the sender or the trip's operator can view or update
create policy "requests_select_parties" on public.delivery_requests
  for select using (
    auth.uid()::text = sender_id
    or exists (
      select 1 from public.trips t
      where t.id = delivery_requests.trip_id and t.operator_id = auth.uid()::text
    )
  );
create policy "requests_insert_sender" on public.delivery_requests
  for insert with check (auth.uid()::text = sender_id and sender_confirmed_assessment = true);
create policy "requests_update_parties" on public.delivery_requests
  for update using (
    auth.uid()::text = sender_id
    or exists (
      select 1 from public.trips t
      where t.id = delivery_requests.trip_id and t.operator_id = auth.uid()::text
    )
  );

-- Concern Reports: authenticated users can insert; only reporter can view their own
create policy "concerns_insert_auth" on public.concern_reports
  for insert with check (auth.uid()::text = reporter_id);
create policy "concerns_select_own" on public.concern_reports
  for select using (auth.uid()::text = reporter_id);

-- Atomic capacity reservation and duplicate-request guard RPC
create or replace function public.create_delivery_request_atomic(
  p_id text,
  p_public_ref text,
  p_trip_id text,
  p_sender_id text,
  p_pickup_town text,
  p_destination_town text,
  p_pickup_area text,
  p_destination_area text,
  p_description text,
  p_category text,
  p_weight_kg numeric,
  p_dimensions text,
  p_deadline date,
  p_handling_needs text[],
  p_assessment_badge text,
  p_assessment_summary jsonb,
  p_sender_confirmed boolean,
  p_indicative_estimate_usd numeric,
  p_handover_note text
) returns public.delivery_requests
language plpgsql
security definer
as $$
declare
  v_trip public.trips%rowtype;
  v_existing_ref text;
  v_created public.delivery_requests%rowtype;
begin
  select * into v_trip from public.trips where id = p_trip_id and status = 'open' for update;
  if not found then
    raise exception 'TRIP_UNAVAILABLE:Selected trip is no longer available.';
  end if;

  select coalesce(public_ref, id) into v_existing_ref
  from public.delivery_requests
  where trip_id = p_trip_id
    and sender_id = p_sender_id
    and status in ('requested', 'accepted', 'in_transit')
  limit 1;

  if v_existing_ref is not null then
    raise exception 'DUPLICATE_REQUEST:You already have an active request (%) for this trip.', v_existing_ref;
  end if;

  if coalesce(p_weight_kg, 0) > v_trip.available_capacity_kg then
    raise exception 'CAPACITY_EXCEEDED:Item weight (% kg) exceeds remaining trip capacity (% kg).', p_weight_kg, v_trip.available_capacity_kg;
  end if;

  if coalesce(p_weight_kg, 0) > 0 then
    update public.trips
    set available_capacity_kg = greatest(0, round((available_capacity_kg - p_weight_kg)::numeric, 2))
    where id = p_trip_id;
  end if;

  insert into public.delivery_requests (
    id, public_ref, trip_id, sender_id, pickup_town, destination_town,
    pickup_area, destination_area, description, category, weight_kg,
    dimensions, deadline, handling_needs, assessment_badge, assessment_summary,
    sender_confirmed_assessment, indicative_estimate_usd, handover_note, status, is_demo
  ) values (
    p_id, p_public_ref, p_trip_id, p_sender_id, p_pickup_town, p_destination_town,
    p_pickup_area, p_destination_area, p_description, p_category, p_weight_kg,
    p_dimensions, p_deadline, p_handling_needs, p_assessment_badge, p_assessment_summary,
    p_sender_confirmed, p_indicative_estimate_usd, p_handover_note, 'requested', false
  )
  returning * into v_created;

  return v_created;
end;
$$;

-- Atomic status update and capacity release on cancellation RPC
create or replace function public.update_delivery_request_status_atomic(
  p_request_id text,
  p_next_status text
) returns public.delivery_requests
language plpgsql
security definer
as $$
declare
  v_prev public.delivery_requests%rowtype;
  v_updated public.delivery_requests%rowtype;
begin
  select * into v_prev from public.delivery_requests where id = p_request_id for update;
  if not found then
    return null;
  end if;

  if v_prev.status in ('requested', 'accepted', 'in_transit')
     and p_next_status = 'cancelled'
     and coalesce(v_prev.weight_kg, 0) > 0 then
    update public.trips
    set available_capacity_kg = round((available_capacity_kg + v_prev.weight_kg)::numeric, 2)
    where id = v_prev.trip_id;
  end if;

  update public.delivery_requests
  set status = p_next_status,
      updated_at = now()
  where id = p_request_id
  returning * into v_updated;

  return v_updated;
end;
$$;

-- Private Storage Bucket for Cargo Photos (never public)
insert into storage.buckets (id, name, public)
values ('cargo-photos', 'cargo-photos', false)
on conflict (id) do nothing;
