def linux_process_stamp(stat, boot_id):
    fields = stat.rsplit(')', 1)[1].split()
    return f'linux:{boot_id.strip()}:{int(fields[19])}'
