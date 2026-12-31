"""concurrency_async.py - OPTIONAL Python/asyncio version of experiment C1 (the proposal names asyncio/pytest).
Needs a database WITH demo funds (sql/08_demo_funds.sql).  ACC-0005 holds 100,000: ten concurrent transfers of 30,000
must let exactly 3 through (balance 10,000) - never an overdraft.
Run:  APEX_DSN=postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db python tests/concurrency_async.py"""
import asyncio, os, uuid
import asyncpg

DSN = os.environ.get("APEX_DSN", "postgresql://apex_app_user:change_me_app@localhost:5432/apexledger_db")

async def one(pool, sender, receiver, owner):
    async with pool.acquire() as c:
        try:
            await c.fetchrow("CALL sp_execute_transfer($1, $2, 30000, $3, $4, '', NULL)", sender, receiver, owner, str(uuid.uuid4()))
            return "OK"
        except asyncpg.exceptions.RaiseError as e:
            return str(e).split(":")[0]

async def main():
    pool = await asyncpg.create_pool(DSN, min_size=10, max_size=10)
    async with pool.acquire() as c:
        row = await c.fetchrow("""SELECT s.account_id AS s, r.account_id AS r, cu.user_id AS u
                                  FROM accounts s JOIN customers cu ON cu.customer_id = s.customer_id,
                                       accounts r
                                  WHERE s.account_number = 'ACC-0005' AND r.account_number = 'ACC-0006'""")
        results = await asyncio.gather(*[one(pool, row["s"], row["r"], row["u"]) for _ in range(10)])
        bal = await c.fetchval("SELECT fn_account_balance($1)", row["s"])
    ok = results.count("OK")
    print(f"results: {sorted(results)}  final balance: {bal}")
    print(("PASS" if ok == 3 and bal == 10000 else "FAIL"), "C1-async - exactly 3 of 10 concurrent transfers succeed; balance 10000.00")
    await pool.close()

asyncio.run(main())
