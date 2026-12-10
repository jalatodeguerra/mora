import argparse


def build_parser():
    parser = argparse.ArgumentParser(description="Print a greeting.")
    parser.add_argument("--name", default="world", help="who to greet")
    return parser


def main(argv=None):
    args = build_parser().parse_args(argv)
    print("Hello, {}!".format(args.name))


if __name__ == "__main__":
    main()
