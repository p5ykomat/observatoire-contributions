"""Run from Toolforge, before starting the worker; no user data or secrets printed."""
import argparse
import sys

from backend.observatory.engine import WIKI, Replica


def main():
    p = argparse.ArgumentParser()
    p.add_argument("--wiki", default="frwiki")
    args = p.parse_args()
    db = Replica()
    checks = [
        ("meta", "catalogue", "SELECT dbname FROM wiki LIMIT 1"),
        (args.wiki, "journal", "SELECT log_id,log_timestamp,log_action,log_params,log_actor,log_deleted FROM logging LIMIT 0"),
        (args.wiki, "comptes", "SELECT user_id,user_name,user_registration FROM user LIMIT 0"),
        (args.wiki, "groupes", "SELECT ug_user,ug_group,ug_expiry FROM user_groups LIMIT 0"),
        (args.wiki, "auteurs", "SELECT actor_id,actor_user FROM actor LIMIT 0"),
        (args.wiki, "révisions", "SELECT rev_actor,rev_timestamp,rev_deleted FROM revision_userindex LIMIT 0"),
        (args.wiki, "archives", "SELECT ar_actor,ar_timestamp,ar_deleted FROM archive_userindex LIMIT 0"),
        ("centralauth", "identités", "SELECT gu_id,gu_name FROM globaluser LIMIT 0"),
        ("centralauth", "rattachements", "SELECT lu_name,lu_wiki,lu_local_id,lu_global_id FROM localuser LIMIT 0"),
        ("centralauth", "groupes globaux", "SELECT gug_user,gug_group,gug_expiry FROM global_user_groups LIMIT 0"),
    ]
    if not WIKI.fullmatch(args.wiki):
        p.error("Code wiki invalide")
    if not db.cnf.is_file():
        print("ERREUR : fichier replica.my.cnf absent. Lancez ceci sous le compte de l'outil, sur Toolforge.")
        return 1
    fail = False
    try:
        for wiki, label, query in checks:
            try:
                db.query(wiki, query)
                print(f"OK {wiki} / {label}")
            except Exception as e:
                fail = True
                # Type and numeric SQL error code only, never raw exception text.
                code = e.args[0] if e.args and isinstance(e.args[0], int) else ""
                print(f"ÉCHEC {wiki} / {label}: {type(e).__name__} {code}")
    finally:
        db.close()
    return int(fail)


if __name__ == "__main__":
    sys.exit(main())
