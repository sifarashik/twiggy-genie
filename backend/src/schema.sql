create table if not exists users (
  id serial primary key,
  email text unique not null,
  password_hash text not null,
  name text,
  address text,
  city text,
  lat double precision,
  lng double precision,
  diet text not null default 'nonveg',
  allergens text[] not null default '{}',
  budget integer not null default 500,
  created_at timestamptz not null default now()
);

create table if not exists restaurants (
  id text primary key,
  name text not null,
  city text not null,
  cuisine text not null,
  description text,
  lat double precision not null,
  lng double precision not null,
  rating numeric(2,1),
  open_hours text,
  is_open boolean not null default true,
  price_band integer
);

create table if not exists dishes (
  id text primary key,
  restaurant_id text not null references restaurants(id),
  name text not null,
  veg_type text not null,
  jain_friendly boolean not null default false,
  spice_level integer,
  allergens text[] not null default '{}',
  price integer not null,
  prep_minutes integer not null,
  rating numeric(2,1)
);
create index if not exists idx_dishes_rest on dishes(restaurant_id);

create table if not exists carts (
  id serial primary key,
  user_id integer not null references users(id),
  restaurant_id text references restaurants(id),
  updated_at timestamptz not null default now()
);
create unique index if not exists idx_carts_user on carts(user_id);

create table if not exists cart_items (
  id serial primary key,
  cart_id integer not null references carts(id) on delete cascade,
  dish_id text not null references dishes(id),
  qty integer not null check (qty > 0),
  unique (cart_id, dish_id)
);

create table if not exists confirmations (
  id text primary key,
  user_id integer not null references users(id),
  cart_hash text not null,
  total integer not null,
  expires_at timestamptz not null,
  used boolean not null default false,
  created_at timestamptz not null default now()
);

create table if not exists orders (
  id serial primary key,
  user_id integer not null references users(id),
  restaurant_id text not null references restaurants(id),
  items jsonb not null,
  total integer not null,
  status text not null default 'PLACED',
  eta_minutes integer,
  created_at timestamptz not null default now(),
  status_updated_at timestamptz not null default now()
);
create index if not exists idx_orders_user on orders(user_id);