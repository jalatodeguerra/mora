import store
from report import describe


def main():
    assert store.fetch_user_data(1)["name"]
    print(" | ".join(describe(i) for i in (1, 2)))


if __name__ == "__main__":
    main()
